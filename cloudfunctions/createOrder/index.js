// createOrder/index.js
const crypto = require('crypto')
const https = require('https')
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()

function padNumber(value, length = 2) {
  return String(value).padStart(length, '0')
}

function generateOrderNo(date = new Date()) {
  const beijingTime = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  const year = padNumber(beijingTime.getUTCFullYear()).slice(-2)
  const month = padNumber(beijingTime.getUTCMonth() + 1)
  const day = padNumber(beijingTime.getUTCDate())
  const hour = padNumber(beijingTime.getUTCHours())
  const minute = padNumber(beijingTime.getUTCMinutes())
  const second = padNumber(beijingTime.getUTCSeconds())
  const random = padNumber(crypto.randomInt(0, 1000000), 6)
  return `FT${year}${month}${day}${hour}${minute}${second}${random}`
}

async function generateUniqueOrderNo(date) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const orderNo = generateOrderNo(date)
    const { data } = await db.collection('orders')
      .where({ orderNo })
      .limit(1)
      .get()
    if (data.length === 0) return orderNo
  }
  throw new Error('订单号生成失败，请重试')
}

async function getAdminUsers() {
  try {
    const { data } = await db.collection('admin_users').limit(100).get()
    return data
  } catch (err) {
    console.warn('读取管理员列表失败:', err.message)
    return []
  }
}

async function getAdminOpenids() {
  const openids = new Set(
    String(process.env.ADMIN_OPENIDS || '')
      .split(',')
      .map(item => item.trim())
      .filter(Boolean)
  )

  const data = await getAdminUsers()
  data.forEach(item => {
    const openid = item.openid || item._openid
    if (openid && item.enabled !== false) openids.add(openid)
  })

  return Array.from(openids)
}

async function getAdminPushPlusTokens() {
  const tokens = new Set()
  const data = await getAdminUsers()
  data.forEach(item => {
    if (item.enabled === false) return
    const token = String(
      item.pushplusToken ||
      item.pushplus_token ||
      item.PUSHPLUS_TOKEN ||
      ''
    ).trim()
    if (token) tokens.add(token)
  })
  return Array.from(tokens)
}

function buildNotificationData(values) {
  const rawFields = process.env.ORDER_ADMIN_TEMPLATE_FIELDS
  if (!rawFields) return null

  let fields
  try {
    fields = JSON.parse(rawFields)
  } catch (err) {
    console.error('ORDER_ADMIN_TEMPLATE_FIELDS 不是合法 JSON:', err)
    return null
  }

  const data = {}
  Object.keys(fields).forEach(templateKey => {
    const valueKey = fields[templateKey]
    const value = values[valueKey]
    if (value !== undefined && value !== null && value !== '') {
      data[templateKey] = { value: String(value) }
    }
  })
  return Object.keys(data).length > 0 ? data : null
}

function formatNotificationDate(date) {
  const beijingTime = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  return `${beijingTime.getUTCFullYear()}年${beijingTime.getUTCMonth() + 1}月${beijingTime.getUTCDate()}日`
}

function cleanMarkdownText(value, maxLength) {
  return String(value || '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function getMerchantWebhookUrls() {
  return String(process.env.MERCHANT_WEBHOOK_URL || '')
    .split(/[\n,]/)
    .map(item => item.trim())
    .filter(Boolean)
}

function postJsonMessage(targetUrl, payload) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(targetUrl)
    } catch (err) {
      reject(new Error('通知地址格式错误'))
      return
    }

    if (target.protocol !== 'https:') {
      reject(new Error('通知地址必须使用 HTTPS'))
      return
    }

    const body = Buffer.from(JSON.stringify(payload))
    const request = https.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 443,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length
      },
      timeout: 5000
    }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const responseText = Buffer.concat(chunks).toString('utf8')
        let result = {}
        try {
          result = JSON.parse(responseText)
        } catch (err) {
          result = { raw: responseText }
        }

        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`通知请求失败 HTTP ${response.statusCode}`))
          return
        }
        resolve(result)
      })
    })

    request.on('timeout', () => request.destroy(new Error('通知请求超时')))
    request.on('error', reject)
    request.write(body)
    request.end()
  })
}

async function postWebhookMessage(webhookUrl, payload) {
  const result = await postJsonMessage(webhookUrl, payload)
  if (result.errcode !== undefined && result.errcode !== 0) {
    throw new Error(`企业微信通知失败 ${result.errcode}: ${result.errmsg || ''}`)
  }
  return result
}

async function notifyMerchantWebhook(order) {
  const webhookUrls = getMerchantWebhookUrls()
  if (webhookUrls.length === 0) return

  const itemSummary = order.items
    .map(item => `${item.name}×${item.quantity}`)
    .join('、')
  const address = order.address || {}
  const addressText = address.fullAddress || [
    address.province,
    address.city,
    address.district,
    address.detail
  ].filter(Boolean).join('')
  const receiver = [address.name, address.phone].filter(Boolean).join('  ')

  const content = [
    '### 新订单通知',
    `> 订单号：<font color="info">${cleanMarkdownText(order.orderNo, 64)}</font>`,
    `> 金额：<font color="warning">${Number(order.totalPrice).toFixed(2)}元</font>`,
    '> 状态：待处理',
    `> 商品：${cleanMarkdownText(itemSummary, 300)}`,
    `> 收货人：${cleanMarkdownText(receiver || '未填写', 100)}`,
    `> 地址：${cleanMarkdownText(addressText || '未填写', 200)}`,
    `> 时间：${cleanMarkdownText(order.createTime, 64)}`
  ].join('\n')

  const results = await Promise.allSettled(
    webhookUrls.map(url => postWebhookMessage(url, {
      msgtype: 'markdown',
      markdown: { content }
    }))
  )

  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.error(`企业微信新订单通知失败（第 ${index + 1} 个 Webhook）:`, result.reason.message)
    }
  })
}

async function notifyPushPlus(order) {
  const adminTokens = await getAdminPushPlusTokens()
  const fallbackToken = String(process.env.PUSHPLUS_TOKEN || '').trim()
  if (adminTokens.length === 0 && !fallbackToken) return

  const itemSummary = order.items
    .map(item => `${item.name}×${item.quantity}`)
    .join('、')
  const content = [
    '### 新订单通知',
    `> 订单号：${cleanMarkdownText(order.orderNo, 64)}`,
    `> 金额：**${Number(order.totalPrice).toFixed(2)}元**`,
    '> 状态：待处理',
    `> 商品：${cleanMarkdownText(itemSummary, 300)}`,
    `> 时间：${cleanMarkdownText(order.createTime, 64)}`,
    '> 请打开小程序订单管理查看收货信息'
  ].join('\n')

  const topic = String(process.env.PUSHPLUS_TOPIC || '').trim()
  const recipients = String(process.env.PUSHPLUS_TO || '').trim()
  const sends = adminTokens.length > 0
    ? adminTokens.map(token => ({ token }))
    : [{
        token: fallbackToken,
        ...(topic ? { topic } : (recipients ? { to: recipients } : {}))
      }]

  const results = await Promise.allSettled(sends.map(async target => {
    const result = await postJsonMessage('https://www.pushplus.plus/send', {
      token: target.token,
      title: `新订单 ¥${Number(order.totalPrice).toFixed(2)}`,
      content,
      template: 'markdown',
      channel: 'wechat',
      ...(target.topic ? { topic: target.topic } : {}),
      ...(target.to ? { to: target.to } : {})
    })
    if (result.code !== 1000) {
      throw new Error(`PushPlus 通知失败 ${result.code}: ${result.msg || '未知错误'}`)
    }
    return result
  }))

  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.error(`PushPlus 管理员通知失败（第 ${index + 1} 个 Token）:`, result.reason.message)
    }
  })
}

async function notifyAdmins(orderNo, orderItems, totalPrice, createTime, createdAt) {
  const templateId = process.env.ORDER_ADMIN_TEMPLATE_ID
  if (!templateId) {
    console.warn('未配置 ORDER_ADMIN_TEMPLATE_ID，跳过新订单订阅消息')
    return
  }

  const adminOpenids = await getAdminOpenids()
  if (adminOpenids.length === 0) {
    console.warn('没有可接收新订单提醒的管理员')
    return
  }

  const itemSummary = orderItems
    .map(item => `${item.name}×${item.quantity}`)
    .join('，')
  const data = buildNotificationData({
    summary: itemSummary.slice(0, 20),
    orderNo,
    totalPrice: `${Number(totalPrice).toFixed(2)}元`,
    orderStatus: '待处理',
    requestDate: formatNotificationDate(createdAt),
    createTime
  })

  if (!data) {
    console.warn('未配置有效的 ORDER_ADMIN_TEMPLATE_FIELDS，跳过订阅消息')
    return
  }

  const sends = adminOpenids.map(async openid => {
    try {
      await cloud.openapi.subscribeMessage.send({
        touser: openid,
        templateId,
        page: process.env.ORDER_ADMIN_PAGE || 'pages/admin/orders',
        data,
        miniprogramState: process.env.ORDER_MINIPROGRAM_STATE || 'formal'
      })
    } catch (err) {
      // 43101 表示管理员尚未授权或授权次数已经用完，不影响下单。
      console.warn(`新订单订阅消息发送失败 (${openid.slice(-6)}):`, err.errCode || err.message)
    }
  })

  await Promise.all(sends)
}

exports.main = async (event, context) => {
  const { buyItems } = event
  const { OPENID } = cloud.getWXContext()

  try {
    if (!Array.isArray(buyItems) || buyItems.length === 0) {
      return { success: false, msg: '订单商品不能为空' }
    }

    const clientRequestId = String(event.clientRequestId || '').trim().slice(0, 64)
    if (clientRequestId) {
      const { data: existingOrders } = await db.collection('orders')
        .where({ openid: OPENID, clientRequestId })
        .limit(1)
        .get()

      if (existingOrders.length > 0) {
        return {
          success: true,
          orderId: existingOrders[0]._id,
          orderNo: existingOrders[0].orderNo || existingOrders[0]._id,
          duplicate: true
        }
      }
    }

    // 1. 查出所有涉及的商品信息
    const productIds = buyItems.map(i => i.productId)
    const { data: products } = await db.collection('products')
      .where({ id: db.command.in(productIds) })
      .get()

    // 2. 生成订单商品明细并计算总价
    let totalPrice = 0
    const orderItems = []
    for (const buy of buyItems) {
      const product = products.find(p => p.id === buy.productId)
      if (!product) {
        return { success: false, msg: `商品 ${buy.productId} 不存在` }
      }
      totalPrice += product.price * buy.quantity
      orderItems.push({
        productId: product.id,
        name: product.name,
        price: product.price,
        quantity: buy.quantity,
        image: Array.isArray(product.image)
          ? product.image
          : (product.image ? [product.image] : []),
        spec: buy.spec || '默认规格'
      })
    }

    // 3. 创建订单
    const now = new Date()
    const createTime = now.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
    const orderNo = await generateUniqueOrderNo(now)
    const orderRes = await db.collection('orders').add({
      data: {
        _openid: OPENID,
        openid: OPENID,
        orderNo,
        items: orderItems,
        address: event.address,
        totalPrice,
        status: 'pending',
        clientRequestId: clientRequestId || null,
        createTime,
        createdAt: db.serverDate()
      }
    })

    const orderData = {
      orderNo,
      items: orderItems,
      address: event.address,
      totalPrice,
      createTime
    }

    // 通知失败不能影响用户下单。
    try {
      await notifyMerchantWebhook(orderData)
    } catch (err) {
      console.error('发送企业微信新订单通知失败:', err)
    }

    try {
      await notifyPushPlus(orderData)
    } catch (err) {
      console.error('发送 PushPlus 新订单通知失败:', err)
    }

    try {
      await notifyAdmins(orderNo, orderItems, totalPrice, createTime, now)
    } catch (err) {
      console.error('发送新订单管理员提醒失败:', err)
    }

    return {
      success: true,
      orderId: orderRes._id,
      orderNo
    }

  } catch (e) {
    console.error(e)
    return { success: false, msg: '下单失败' }
  }
}

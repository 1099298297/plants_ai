const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const ORDER_STATUSES = ['pending', 'paid', 'shipped', 'completed', 'cancelled']
const ACTIVE_STATUSES = ['pending', 'paid']

function envAdminOpenids() {
  return String(process.env.ADMIN_OPENIDS || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
}

async function getAdminOpenids() {
  const openids = new Set(envAdminOpenids())

  try {
    const { data } = await db.collection('admin_users').limit(100).get()
    data.forEach(item => {
      const openid = item.openid || item._openid
      if (openid && item.enabled !== false) {
        openids.add(openid)
      }
    })
  } catch (err) {
    // admin_users 尚未创建时仍允许使用云函数环境变量配置管理员。
    console.warn('读取 admin_users 失败，仅使用环境变量中的管理员:', err.message)
  }

  return Array.from(openids)
}

async function isAdmin(openid) {
  if (!openid) return false
  const openids = await getAdminOpenids()
  return openids.includes(openid)
}

function normalizeStatus(status) {
  return ORDER_STATUSES.includes(status) ? status : ''
}

async function getSession() {
  const pendingQuery = db.collection('orders').where({ status: 'pending' })
  const paidQuery = db.collection('orders').where({ status: 'paid' })
  const activeQuery = db.collection('orders').where({ status: _.in(ACTIVE_STATUSES) })

  const [pendingCountRes, paidCountRes, latestRes] = await Promise.all([
    pendingQuery.count(),
    paidQuery.count(),
    activeQuery.orderBy('createdAt', 'desc').limit(1).get()
  ])
  const pendingCount = pendingCountRes.total || 0
  const paidCount = paidCountRes.total || 0

  return {
    success: true,
    isAdmin: true,
    activeCount: pendingCount + paidCount,
    pendingCount,
    paidCount,
    latestActive: latestRes.data[0] || null,
    templateId: process.env.ORDER_ADMIN_TEMPLATE_ID || ''
  }
}

async function queryOrderPage(where, page, pageSize) {
  const query = db.collection('orders').where(where)
  const [countRes, orderRes] = await Promise.all([
    query.count(),
    query
      .orderBy('createdAt', 'desc')
      .skip(page * pageSize)
      .limit(pageSize)
      .get()
  ])
  return { countRes, orderRes }
}

function buildOrderListResult(countRes, orderRes, page, pageSize, keyword) {
  const total = countRes.total || 0
  return {
    success: true,
    isAdmin: true,
    orders: orderRes.data,
    total,
    page,
    pageSize,
    searchKeyword: keyword,
    hasMore: page * pageSize + orderRes.data.length < total
  }
}

async function listOrders(event) {
  const page = Math.max(0, Number(event.page) || 0)
  const pageSize = Math.min(50, Math.max(1, Number(event.pageSize) || 20))
  const status = normalizeStatus(event.status)
  const keyword = String(event.keyword || '')
    .trim()
    .replace(/^#/, '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 32)
  let where = status ? { status } : {}
  if (event.status === 'active') {
    where = { status: _.in(ACTIVE_STATUSES) }
  }

  if (keyword) {
    const keywordPattern = db.RegExp({
      regexp: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      options: 'i'
    })

    const byOrderNo = await queryOrderPage({ ...where, orderNo: keywordPattern }, page, pageSize)
    if ((byOrderNo.countRes.total || 0) > 0) {
      return buildOrderListResult(
        byOrderNo.countRes,
        byOrderNo.orderRes,
        page,
        pageSize,
        keyword
      )
    }

    // 历史订单没有 orderNo，仍支持继续按原 _id 查询。
    const byId = await queryOrderPage({ ...where, _id: keywordPattern }, page, pageSize)
    return buildOrderListResult(byId.countRes, byId.orderRes, page, pageSize, keyword)
  }

  const pageResult = await queryOrderPage(where, page, pageSize)
  return buildOrderListResult(
    pageResult.countRes,
    pageResult.orderRes,
    page,
    pageSize,
    keyword
  )
}

async function updateOrderStatus(orderId, nextStatus) {
  if (!orderId) throw new Error('缺少订单 ID')

  await db.runTransaction(async transaction => {
    const orderRes = await transaction.collection('orders').doc(orderId).get()
    const order = orderRes.data
    if (!order) throw new Error('订单不存在')

    if (nextStatus === 'shipped' && order.status !== 'paid') {
      throw new Error('请先将订单标记为已支付')
    }
    if (nextStatus === 'completed' && order.status !== 'shipped') {
      throw new Error('只有已发货订单可以完成')
    }
    const data = {
      status: nextStatus,
      updateTime: db.serverDate()
    }
    if (nextStatus === 'shipped') data.shippedAt = db.serverDate()
    if (nextStatus === 'completed') data.completedAt = db.serverDate()
    await transaction.collection('orders').doc(orderId).update({ data })
  })
}

async function markOrderPaid(orderId) {
  if (!orderId) throw new Error('缺少订单 ID')

  await db.runTransaction(async transaction => {
    const orderRes = await transaction.collection('orders').doc(orderId).get()
    const order = orderRes.data
    if (!order) throw new Error('订单不存在')
    if (order.status !== 'pending') throw new Error('只有未支付订单可以标记支付')

    await transaction.collection('orders').doc(orderId).update({
      data: {
        status: 'paid',
        paidAt: db.serverDate(),
        paymentUpdatedBy: 'admin',
        updateTime: db.serverDate()
      }
    })
  })
}

async function correctOrderStatus(orderId, targetStatus, reason, operatorOpenid) {
  if (!orderId) throw new Error('缺少订单 ID')

  const nextStatus = normalizeStatus(targetStatus)
  if (!nextStatus) throw new Error('目标订单状态无效')

  await db.runTransaction(async transaction => {
    const orderRes = await transaction.collection('orders').doc(orderId).get()
    const order = orderRes.data
    if (!order) throw new Error('订单不存在')
    if (order.status === nextStatus) throw new Error('订单已经是目标状态')

    const now = new Date()
    const history = Array.isArray(order.statusCorrectionHistory)
      ? order.statusCorrectionHistory.slice(-19)
      : []
    history.push({
      from: order.status || '',
      to: nextStatus,
      reason: String(reason || '').trim().slice(0, 200),
      operatorOpenid: operatorOpenid || '',
      time: now
    })

    const data = {
      status: nextStatus,
      statusCorrectedAt: db.serverDate(),
      statusCorrectedBy: operatorOpenid || '',
      statusCorrectionReason: String(reason || '').trim().slice(0, 200),
      statusCorrectionHistory: history,
      cancelledAt: nextStatus === 'cancelled' ? (order.cancelledAt || db.serverDate()) : null,
      updateTime: db.serverDate()
    }

    if (nextStatus === 'pending') {
      data.paidAt = null
      data.shippedAt = null
      data.completedAt = null
    } else if (nextStatus === 'paid') {
      data.paidAt = order.paidAt || db.serverDate()
      data.shippedAt = null
      data.completedAt = null
    } else if (nextStatus === 'shipped') {
      data.paidAt = order.paidAt || db.serverDate()
      data.shippedAt = order.shippedAt || db.serverDate()
      data.completedAt = null
    } else if (nextStatus === 'completed') {
      data.paidAt = order.paidAt || db.serverDate()
      data.shippedAt = order.shippedAt || db.serverDate()
      data.completedAt = order.completedAt || db.serverDate()
    }

    await transaction.collection('orders').doc(orderId).update({ data })
  })
}

exports.main = async (event = {}) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || 'session'
  let admin = false

  try {
    admin = await isAdmin(OPENID)
  } catch (err) {
    console.error('验证管理员身份失败:', err)
    return {
      success: false,
      isAdmin: false,
      openid: OPENID || '',
      msg: '管理员身份验证失败'
    }
  }

  if (action === 'identity' || !admin) {
    return {
      success: admin,
      isAdmin: admin,
      openid: OPENID || '',
      msg: admin ? '' : '当前账号不是订单管理员'
    }
  }

  try {
    if (action === 'session') {
      return await getSession()
    }

    if (action === 'list') {
      return await listOrders(event)
    }

    if (action === 'ship') {
      await updateOrderStatus(event.orderId, 'shipped')
      return { success: true, isAdmin: true, msg: '订单已标记为已发货' }
    }

    if (action === 'complete') {
      await updateOrderStatus(event.orderId, 'completed')
      return { success: true, isAdmin: true, msg: '订单已完成' }
    }

    if (action === 'markPaid') {
      await markOrderPaid(event.orderId)
      return { success: true, isAdmin: true, msg: '订单已标记为已支付' }
    }

    if (action === 'correctStatus') {
      await correctOrderStatus(
        event.orderId,
        event.targetStatus,
        event.reason,
        OPENID
      )
      return {
        success: true,
        isAdmin: true,
        status: normalizeStatus(event.targetStatus),
        msg: '订单状态已纠正'
      }
    }

    return {
      success: false,
      isAdmin: true,
      msg: '不支持的管理操作'
    }
  } catch (err) {
    console.error('管理订单操作失败:', err)
    return {
      success: false,
      isAdmin: admin,
      msg: err.message || '管理操作失败'
    }
  }
}

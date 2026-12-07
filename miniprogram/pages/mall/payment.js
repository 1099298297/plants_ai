//payment.js
Page({
  data: {
    orderId: '',
    order: {}
  },

  onLoad(options) {
    if (options.orderId) {
      this.setData({ orderId: options.orderId })
      this.getOrder()
    }
  },

  async getOrder() {
    const db = wx.cloud.database()
    try {
      const res = await db.collection('orders').doc(this.data.orderId).get()
      const order = res.data
      
      let statusText = "";
      if(order.status === "pending"){
        statusText = "待支付";
      }else if(order.status === "paid"){
        statusText = "已支付";
      }else{
        statusText = order.status;
      }

      this.setData({
        order: {
          ...order,
          displayNo: order.orderNo || order._id,
          fixedPrice: order.totalPrice.toFixed(2),
          statusText: statusText
        }
      })
    } catch (err) {
      console.error('获取订单失败', err)
    }
  },

  toPay() {
    wx.showModal({
      title: '确认支付',
      content: '确定支付该订单？',
      success: (res) => {
        if (res.confirm) {
          this.doPay()
        }
      }
    })
  },

  // ✅ 修复：调用云函数支付（有权限、有提示、不会静默失败）
  async doPay() {
    wx.showLoading({ title: '支付中...' })

    wx.cloud.callFunction({
      name: 'payOrder',
      data: { orderId: this.data.orderId }
    }).then(res => {
      wx.hideLoading()
      
      if (res.result.success) {
        wx.showToast({ title: '支付成功' })
        setTimeout(() => {
          wx.redirectTo({ url: '/pages/mall/order' })
        }, 1200)
      } else {
        // ✅ 自动提示失败，不会卡住
        wx.showToast({
          title: res.result.msg || '支付失败',
          icon: 'none'
        })
      }
    }).catch(err => {
      wx.hideLoading()
      wx.showToast({ title: '支付请求失败', icon: 'none' })
      console.error(err)
    })
  }
})

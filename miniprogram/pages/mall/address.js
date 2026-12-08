// pages/mall/address.js
Page({

  /**
   * 页面的初始数据
   */
  data: {
    addresses: [],
    isSelectMode: false
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad(options) {
    // 检查是否是选择地址模式
    const isSelectMode = options.select === 'true';
    this.setData({ isSelectMode });
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady() {

  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow() {
    this.loadAddresses();
  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide() {

  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload() {

  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  async onPullDownRefresh() {
    try {
      await this.loadAddresses()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom() {

  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage() {

  },

  // 加载地址列表（从云数据库）
  async loadAddresses() {
    try {
      const db = wx.cloud.database()
      const res = await db.collection('mall_addresses')
        .where({})
        .orderBy('createTime', 'desc')
        .get()
      const addresses = res.data.map(address => ({
        ...address,
        isDefault: address.isDefault === true
      }))

      // 历史数据可能没有默认地址或同时存在多个默认地址，这里自动修复
      let defaultAddress = addresses.find(address => address.isDefault)
      if (!defaultAddress && addresses.length > 0) {
        defaultAddress = addresses[0]
        try {
          await db.collection('mall_addresses').doc(defaultAddress._id)
            .update({ data: { isDefault: true } })
          defaultAddress.isDefault = true
        } catch (repairErr) {
          console.warn('自动修复默认地址失败', repairErr)
        }
      } else if (defaultAddress) {
        const duplicateDefaults = addresses.filter(address =>
          address.isDefault && address._id !== defaultAddress._id
        )
        try {
          await Promise.all(duplicateDefaults.map(address =>
            db.collection('mall_addresses').doc(address._id)
              .update({ data: { isDefault: false } })
          ))
          duplicateDefaults.forEach(address => {
            address.isDefault = false
          })
        } catch (repairErr) {
          console.warn('清理重复默认地址失败', repairErr)
        }
      }

      // 默认地址始终排在最前面
      addresses.sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
      this.setData({ addresses })
    } catch (err) {
      console.error('加载地址失败', err)
      this.setData({ addresses: [] })
    }
  },

  // 新增地址
  addAddress() {
    wx.navigateTo({
      url: '/pages/mall/address-edit'
    });
  },

  // 编辑地址
  editAddress(e) {
    const { id } = e.currentTarget.dataset;
    wx.navigateTo({
      url: `/pages/mall/address-edit?id=${id}`
    });
  },

  // 删除地址
  deleteAddress(e) {
    const { id } = e.currentTarget.dataset;
    wx.showModal({
      title: '删除地址',
      content: '确定要删除这个地址吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            const db = wx.cloud.database()
            const address = this.data.addresses.find(addr => addr._id === id);
            
            await db.collection('mall_addresses').doc(id).remove()

            // 重新加载时会自动把剩余地址中的一个设为默认
            await this.loadAddresses()
            wx.showToast({ title: '删除成功', icon: 'success' })
          } catch (err) {
            console.error('删除地址失败', err)
            wx.showToast({ title: '删除失败', icon: 'none' })
          }
        }
      }
    });
  },

  // 选择地址
  selectAddress(e) {
    if (!this.data.isSelectMode) return;
    
    const { id } = e.currentTarget.dataset;
    const address = this.data.addresses.find(addr => addr._id === id);
    
    if (address) {
      // 将选中的地址返回给上一页
      const pages = getCurrentPages();
      const prevPage = pages[pages.length - 2];
      
      if (prevPage) {
        prevPage.setData({
          selectedAddress: address
        });
        wx.navigateBack();
      }
    }
  }
})

const PRODUCT_CATEGORY_NAMES = {
  plants: '植物',
  plant: '植物',
  tools: '工具',
  tool: '工具',
  pots: '花盆',
  pot: '花盆',
  fertilizers: '肥料',
  fertilizer: '肥料',
};

function getCategoryName(category) {
  if (category === undefined || category === null || String(category).trim() === '') {
    return '未分类';
  }

  const key = String(category).trim();
  return PRODUCT_CATEGORY_NAMES[key.toLowerCase()] || key;
}

function formatPrice(price) {
  const amount = Number(price);
  return Number.isFinite(amount) ? amount.toFixed(2) : '0.00';
}

Page({
  data: {
    product: null,
    isFavorite: false,
    showModal: false,
    selectedSpecs: {},
    specKeys: [],
    actionType: "",
    isLoading: false,
    qty: 1,          // 新增
    maxStock: 999,   // 新增
    currentImageIndex: 0,
    swiperHeight: 0,
    specsReady: true,
    summaryDocked: false,
    summarySpacerHeight: 0
  },

  // 每次显示页面都刷新（包括返回）
  onShow() {
    const pages = getCurrentPages();
    const currentPage = pages[pages.length - 1];
    const productId = currentPage.options.id;

    if (productId) {
      this.loadProductDetail(productId);
      this.checkFavoriteStatus(productId);
    }
  },

  // 从后端云接口获取商品详情（实时库存）
  loadProductDetail(productId) {
    this.setData({ isLoading: true })
    wx.cloud.callFunction({
      name: 'getProductDetail',
      data: { id: productId }
    }).then(res => {
      const result = res.result || {}
      if (!result.success) {
        this.setData({ isLoading: false })
        wx.showToast({ title: result.msg || '商品加载失败', icon: 'none' })
        return
      }

      const product = result.data
      this.imageHeights = {}
      this.layoutMeasured = false
      this.summaryCardHeight = 0
      this.actionBarHeight = 0

      // 格式化页面数据
      const formatProduct = {
        ...product,
        images: Array.isArray(product.image) ? product.image : (product.image ? [product.image] : []),
        priceText: formatPrice(product.price),
        categoryName: getCategoryName(product.category),
        stock: product.stock || 0,
        details: [
          { label: '商品编号', value: 'SP' + product.id },
          { label: '商品分类', value: getCategoryName(product.category) }
        ],
        specs: product.specs || {}
      }

      const specKeys = Object.keys(formatProduct.specs)
      this.setData({
        product: formatProduct,
        specKeys,
        selectedSpecs: {},
        specsReady: specKeys.length === 0,
        currentImageIndex: 0,
        swiperHeight: 0,
        summaryDocked: false,
        summarySpacerHeight: 0,
        isLoading: false
      })
    }).catch(err => {
      console.error('请求失败', err)
      this.setData({ isLoading: false })
      wx.showToast({ title: '商品加载失败，请重试', icon: 'none' })
    })
  },

  noop(){},

  retryLoad() {
    const pages = getCurrentPages()
    const currentPage = pages[pages.length - 1]
    const productId = currentPage.options.id
    if (productId) this.loadProductDetail(productId)
  },

  goBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: '/pages/mall/mall' })
    })
  },

  onProductImageLoad(e) {
    const { width, height } = e.detail
    const index = Number(e.currentTarget.dataset.index)
    if (!width || !height) return

    const windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    const fullHeight = Math.round(windowInfo.windowWidth * height / width)

    this.imageHeights = this.imageHeights || {}
    this.imageHeights[index] = fullHeight

    if (index === this.data.currentImageIndex) {
      this.setData({ swiperHeight: fullHeight }, () => {
        if (!this.layoutMeasured) {
          this.measureSummaryLayout()
        } else {
          this.updateSummaryDock()
        }
      })
    }
  },

  onSwiperChange(e) {
    const currentImageIndex = e.detail.current
    const fullHeight = this.imageHeights && this.imageHeights[currentImageIndex]
    this.setData({
      currentImageIndex,
      swiperHeight: fullHeight || 0
    }, () => this.updateSummaryDock())
  },

  onPageScroll(e) {
    this.pageScrollTop = e.scrollTop || 0
    this.updateSummaryDock()
  },

  measureSummaryLayout() {
    const windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    const query = this.createSelectorQuery()
    query.select('.summary-card').boundingClientRect()
    query.select('.action-bar').boundingClientRect()
    query.selectViewport().scrollOffset()
    query.exec(result => {
      const cardRect = result && result[0]
      const actionBarRect = result && result[1]
      if (!cardRect || !actionBarRect) return

      const gapPx = windowInfo.windowWidth * 12 / 750
      this.summaryCardHeight = cardRect.height
      this.actionBarHeight = actionBarRect.height
      this.summaryFloatingTop = windowInfo.windowHeight - actionBarRect.height - gapPx - cardRect.height
      this.summaryDockPadding = windowInfo.windowWidth * 24 / 750
      this.pageScrollTop = result[2] ? result[2].scrollTop : (this.pageScrollTop || 0)
      this.layoutMeasured = true

      this.setData({
        summarySpacerHeight: Math.round(cardRect.height + this.summaryDockPadding)
      }, () => this.updateSummaryDock())
    })
  },

  updateSummaryDock() {
    if (!this.layoutMeasured || !this.data.swiperHeight) return

    const dockThreshold = this.data.swiperHeight + this.summaryDockPadding - this.summaryFloatingTop
    const summaryDocked = (this.pageScrollTop || 0) >= Math.max(0, dockThreshold)
    if (summaryDocked !== this.data.summaryDocked) {
      this.setData({ summaryDocked })
    }
  },

  showSpecModal() {
    const product = this.data.product;
    if (this.data.isLoading || !product) return;
    this.setData({
      showModal: true,
      actionType: "cart",
      selectedSpecs: {},
      specsReady: this.data.specKeys.length === 0,
      qty: 1,
      maxStock: product.stock || 999
    });
  },

  showBuyModal() {
    const product = this.data.product;
    if (this.data.isLoading || !product) return;
    this.setData({
      showModal: true,
      actionType: "buy",
      selectedSpecs: {},
      specsReady: this.data.specKeys.length === 0,
      qty: 1,
      maxStock: product.stock || 999
    });
  },

  // ========== 真正互斥选择 ==========
  selectSpecItem(e) {
    const key = e.currentTarget.dataset.key;
    const val = e.currentTarget.dataset.val;
    const selected = { ...this.data.selectedSpecs };

    if (selected[key] === val) {
      selected[key] = null;
    } else {
      selected[key] = val;
    }

    this.setData({
      selectedSpecs: selected,
      specsReady: this.data.specKeys.every(specKey => Boolean(selected[specKey]))
    });
  },

  confirmSpec() {
    const { selectedSpecs, specKeys } = this.data;
    if (this.data.isLoading || !this.data.product) return;

    for (let k of specKeys) {
      if (!selectedSpecs[k]) {
        wx.showToast({ title: '请选择全部规格', icon: 'none' });
        return;
      }
    }

    let specText = '';
    specKeys.forEach(k => {
      specText += k + '：' + selectedSpecs[k] + ' ';
    });
    if (this.data.actionType === 'cart') {
      this.addToCartWithSpec(specText, this.data.qty);
    } else {
      this.buyNowWithSpec(specText, this.data.qty);
    }

    this.setData({ showModal: false });
  },

  closeModal() {
    this.setData({ showModal: false });
  },

  addToCartWithSpec(spec, qty = 1) {
    const p = this.data.product;
    console.log(p);
    let cart = wx.getStorageSync('cart') || [];
  
    // 🔥 查找：同商品 ID + 同规格 spec
    const idx = cart.findIndex(i => i.id === p.id && i.spec === spec);
  
    if (idx > -1) {
      // ✅ 找到 → 数量叠加（加上本次选择的 qty）
      cart[idx].quantity += qty;
    } else {
      // ✅ 没找到 → 新增一条，并生成唯一 uid
      cart.push({
        uid: Date.now() + '' + Math.floor(Math.random() * 10000), // 唯一ID
        id: p.id,
        name: p.name,
        price: p.price,
        image: [p.images[0]],
        spec: spec,
        quantity: qty,
        selected: false
      });
    }
  
    wx.setStorageSync('cart', cart);
    wx.showToast({ title: '加入成功' });
  },

  buyNowWithSpec(spec,qty = 1) {
    const p = this.data.product;
    const data = [{
      id: p.id,
      name: p.name,
      price: p.price,
      image: [p.images[0]],
      spec: spec,
      quantity: qty,
      selected: true
    }];
    wx.setStorageSync('tempCheckoutCart', data);
    wx.navigateTo({ url: '/pages/mall/checkout/checkout?from=product' });
  },

  // 数量 +
  addQty() {
    let { qty, maxStock } = this.data;
    if (qty >= maxStock) return;
    this.setData({ qty: qty + 1 });
  },

  // 数量 -
  cutQty() {
    let { qty } = this.data;
    if (qty <= 1) return;
    this.setData({ qty: qty - 1 });
  },

  // 原有逻辑
  checkFavoriteStatus(productId) {
    const favorites = wx.getStorageSync('favorites') || [];
    const isFavorite = favorites.some(id => String(id) === String(productId));
    this.setData({ isFavorite });
  },

  toggleFavorite() {
    if (this.data.isLoading || !this.data.product) return;
    const productId = String(this.data.product.id);
    const nextFavorite = !this.data.isFavorite;
    let favorites = wx.getStorageSync('favorites') || [];
    if (this.data.isFavorite) {
      favorites = favorites.filter(id => String(id) !== productId);
    } else {
      favorites.push(productId);
    }
    wx.setStorageSync('favorites', favorites);
    this.setData({ isFavorite: nextFavorite });
    wx.showToast({ title: nextFavorite ? '已收藏' : '已取消收藏', icon: 'success' });
  },

  addToCart() { this.showSpecModal(); },
  buyNow() { this.showBuyModal(); }
});

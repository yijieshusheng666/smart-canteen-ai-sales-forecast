Component({
  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    maskClosable: { type: Boolean, value: true },
  },

  methods: {
    onClose() {
      this.triggerEvent('close');
    },
    onMask() {
      if (this.data.maskClosable) this.triggerEvent('close');
    },
    noop() {},
  },
});

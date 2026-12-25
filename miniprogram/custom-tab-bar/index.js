const store = require('../utils/store.js');
const { icon } = require('../utils/util.js');

Component({
  data: {
    items: [],
    active: '',
  },

  lifetimes: {
    attached() {
      this.refresh();
    },
  },

  methods: {
    /** 重新按当前角色计算可见的 tab，并高亮当前页。 */
    refresh(activeKey) {
      const items = store.visibleTabs().map((t) => ({
        key: t.key,
        label: t.label,
        path: t.path,
        iconOff: icon(t.icon),
        iconOn: icon(t.icon, '-on'),
      }));
      const active = activeKey || this.data.active || (items[0] && items[0].key) || '';
      this.setData({ items, active });
    },

    onTap(e) {
      const { key, path } = e.currentTarget.dataset;
      if (key === this.data.active) return;
      wx.switchTab({ url: path });
    },
  },
});

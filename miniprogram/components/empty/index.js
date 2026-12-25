const { icon } = require('../../utils/util.js');

Component({
  properties: {
    name: { type: String, value: 'inbox' },
    title: { type: String, value: '' },
    sub: { type: String, value: '' },
    action: { type: String, value: '' },
  },

  data: {
    iconPath: '',
  },

  observers: {
    'name, title': function () {
      this.setData({ iconPath: icon(this.data.name, '-on') });
    },
  },

  methods: {
    onAction() {
      this.triggerEvent('action');
    },
  },
});

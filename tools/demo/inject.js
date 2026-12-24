// Runs in the dashboard's frame before its own scripts: a scripted clock, and a
// fake agent in place of the event stream and the POST routes.
if (window !== top) {
  const RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(top.now); }
    static now() { return top.now; }
  };
  window.EventSource = class {
    constructor() { this.on = {}; top.agent = this; }
    addEventListener(type, f) { this.on[type] = f; }
    send(type, data) { this.on[type]?.({ data: JSON.stringify(data) }); }
    close() {}
  };
  window.fetch = async (url, o) => top.onPost(url, JSON.parse(o.body));
}

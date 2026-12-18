/* global self */
// A dedicated worker on the frozen host that reaches for another host.
fetch("http://other-a.test/from-worker.json").then(() => self.postMessage("reached"), () => self.postMessage("blocked"));

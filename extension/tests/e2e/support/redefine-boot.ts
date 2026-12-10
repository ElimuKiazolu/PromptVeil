/**
 * A start-up script that changes the network functions the way real sites
 * do, for the net-page-redefines check. Gemini's boot module wraps
 * XMLHttpRequest.prototype.send (and timers, Promise, …) with
 * Object.defineProperty({configurable, writable, value: wrapper(current)})
 * inside a try/catch whose handler (_DumpException) the same module only
 * defines later; when defineProperty threw, the handler was not there yet
 * and the page stopped loading. This script does the same to every guarded
 * function, plus a plain assignment as other libraries do, and marks the
 * root element: data-e2e-booted when it ran through, data-e2e-boot-error
 * with the error's name when it did not.
 */

/** Query parameter that makes the copy's pages include the script. */
export const REDEFINE_QUERY = 'redefine=1';

export function redefineBootScript(): string {
  return `(function () {
  var root = document.documentElement;
  var boot = window;
  try {
    var wrapOnTop = function (owner, key) {
      var current = owner[key];
      Object.defineProperty(owner, key, {
        configurable: true,
        writable: true,
        value: function () { return current.apply(this, arguments); }
      });
    };
    wrapOnTop(window, 'fetch');
    wrapOnTop(XMLHttpRequest.prototype, 'send');
    wrapOnTop(WebSocket.prototype, 'send');
    wrapOnTop(Navigator.prototype, 'sendBeacon');
    var open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function () {
      return open.apply(this, arguments);
    };
    root.setAttribute('data-e2e-booted', 'true');
  } catch (error) {
    root.setAttribute('data-e2e-boot-error', error && error.name ? error.name : 'unknown');
    boot._DumpException(error);
  }
  boot._DumpException = function () {};
})();`;
}

/** Runs inside an opaque sandbox. No host storage, credentials, or DOM access is granted. */
export const widgetStateBridge = String.raw`
(function () {
  var values = window.__widgetStateValues || {}, restoring = false, ready = false;
  delete window.__widgetStateValues;
  function customState() {
    return Object.fromEntries(Object.entries(values).filter(function (entry) { return entry[0].startsWith('custom:'); }).map(function (entry) { return [entry[0].slice(7), entry[1]]; }));
  }
  window.widgetState = customState();
  function send(patch) {
    patch = Object.fromEntries(Object.entries(patch).filter(function (entry) { return JSON.stringify(values[entry[0]]) !== JSON.stringify(entry[1]); }));
    if (!Object.keys(patch).length) return false;
    values = Object.assign(Object.create(null), values, patch);
    parent.postMessage({type:'agentcanvas:widget-state-patch', patch:patch}, '*');
    return true;
  }
  window.setWidgetState = function (patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('setWidgetState expects an object patch');
    var encoded = JSON.parse(JSON.stringify(patch));
    if (!send(Object.fromEntries(Object.entries(encoded).map(function (entry) { return ['custom:' + entry[0], entry[1]]; })))) return;
    window.widgetState = customState();
    dispatchEvent(new CustomEvent('widgetstate', {detail:window.widgetState}));
  };
  function eligible(element) {
    return !element.closest('[data-widget-persist="off"]') && !['password','file','hidden'].includes(element.type);
  }
  function key(element) {
    var name = element.getAttribute('data-widget-key') || element.id;
    if (!name) {
      var path = [], node = element;
      while (node && node !== document.body) {
        path.unshift(Array.prototype.indexOf.call(node.parentElement ? node.parentElement.children : [], node));
        node = node.parentElement;
      }
      name = 'path:' + path.join('.');
    }
    return 'control:' + element.tagName.toLowerCase() + ':' + (element.type || '') + ':' + name;
  }
  function read(element) {
    if (element.matches('input[type="checkbox"],input[type="radio"]')) return {checked:element.checked};
    if (element.tagName === 'SELECT') return {selected:Array.from(element.selectedOptions).map(function (option) { return option.value; })};
    if (element.tagName === 'BUTTON' || element.matches('input[type="button"],input[type="submit"],input[type="reset"]')) {
      var result = {disabled:element.disabled, pressed:element.getAttribute('aria-pressed'), expanded:element.getAttribute('aria-expanded')};
      if (element.tagName === 'BUTTON' && !element.children.length) result.label = element.textContent;
      else if (element.tagName === 'INPUT') result.value = element.value;
      return result;
    }
    if (element.isContentEditable) return {text:element.textContent};
    return {value:element.value};
  }
  var selector = 'input,textarea,select,button,[contenteditable="true"]';
  function capture() {
    if (restoring || !ready) return;
    var patch = {};
    document.querySelectorAll(selector).forEach(function (element) {
      if (!eligible(element)) return;
      var id = key(element), value = read(element);
      if (JSON.stringify(value) !== JSON.stringify(values[id])) patch[id] = value;
    });
    send(patch);
  }
  function restore() {
    if (!ready) return;
    restoring = true;
    try {
      document.querySelectorAll(selector).forEach(function (element) {
        if (!eligible(element)) return;
        var saved = values[key(element)];
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
        var before = JSON.stringify(read(element));
        if (typeof saved.checked === 'boolean' && element.matches('input[type="checkbox"],input[type="radio"]')) element.checked = saved.checked;
        if (Array.isArray(saved.selected) && element.tagName === 'SELECT') Array.from(element.options).forEach(function (option) { option.selected = saved.selected.includes(option.value); });
        if (typeof saved.value === 'string' && 'value' in element) element.value = saved.value;
        if (typeof saved.text === 'string' && element.isContentEditable) element.textContent = saved.text;
        if (element.tagName === 'BUTTON' || element.matches('input[type="button"],input[type="submit"],input[type="reset"]')) {
          if (typeof saved.disabled === 'boolean') element.disabled = saved.disabled;
          if (typeof saved.label === 'string' && element.tagName === 'BUTTON' && !element.children.length) element.textContent = saved.label;
          ['pressed','expanded'].forEach(function (attr) {
            if (saved[attr] === null) element.removeAttribute('aria-' + attr);
            else if (typeof saved[attr] === 'string') element.setAttribute('aria-' + attr, saved[attr]);
          });
        }
        if (before !== JSON.stringify(read(element)) && !element.matches('button,input[type="button"],input[type="submit"],input[type="reset"]')) {
          element.dispatchEvent(new Event('input', {bubbles:true}));
          element.dispatchEvent(new Event('change', {bubbles:true}));
        }
      });
    } finally { restoring = false; }
  }
  // Capture before the parent can unmount this view; handlers have already run in the target.
  document.addEventListener('input', capture);
  document.addEventListener('change', capture);
  document.addEventListener('click', function () { capture(); queueMicrotask(capture); setTimeout(capture, 0); });
  addEventListener('pagehide', capture);
  addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || event.data.type !== 'agentcanvas:widget-state') return;
    values = event.data.values || {};
    window.widgetState = customState();
    restore();
    dispatchEvent(new CustomEvent('widgetstate', {detail:window.widgetState}));
  });
  document.addEventListener('DOMContentLoaded', function () { ready = true; restore(); });
})();
`

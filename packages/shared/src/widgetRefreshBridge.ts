/** The host owns refresh for data widgets, including controls in older generated HTML.
 * Keep legacy nodes so their setup code can still bind handlers without throwing.
 */
export const widgetRefreshBridge = `(() => {
  const selector = 'button,[role="button"],input[type="button"],input[type="submit"],[data-widget-refresh]';
  const refreshLabel = /^(?:refresh|refresh now|refresh data|refresh weather|refreshing[.…]*)$/i;
  function reconcile() {
    document.querySelectorAll(selector).forEach(control => {
      const label = (control.getAttribute('aria-label') || control.value || control.textContent || '')
        .replace(/[↻⟳🔄]/gu, '').trim().replace(/\\s+/g, ' ');
      if (control.hasAttribute('data-widget-refresh') || /^(?:refresh|refresh-now|refresh-button)$/i.test(control.id) || refreshLabel.test(label)) {
        if (!control.hasAttribute('data-agentcanvas-refresh-control')) control.setAttribute('data-agentcanvas-refresh-control', '');
      }
    });
  }
  new MutationObserver(reconcile).observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-label', 'id', 'value', 'role', 'type', 'data-widget-refresh']
  });
  document.addEventListener('DOMContentLoaded', reconcile);
  reconcile();
})();`

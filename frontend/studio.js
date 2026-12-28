const params = new URLSearchParams(window.location.search);
const orderId = params.get('orderId');
const $ = (id) => document.getElementById(id);

function toast(message) {
  const el = $('studioToast');
  el.textContent = message;
  el.classList.add('show');
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => el.classList.remove('show'), 3000);
}

if (!orderId) {
  $('loadMessage').textContent = 'Open Studio from a completed report in your PlagX dashboard.';
  $('workspaceStatus').textContent = 'No report selected';
} else {
  $('loadMessage').textContent = 'Report selected. Document loading will be connected in Step 2.';
  $('workspaceStatus').textContent = 'Report ID: ' + orderId;
}

$('humanizeAllBtn').addEventListener('click', () => {
  toast('The document and highlighted passages will be connected in the next build step.');
});
$('downloadBtn').addEventListener('click', () => toast('DOCX export will be enabled after document loading is connected.'));
$('recheckBtn').addEventListener('click', () => toast('Re-check will be connected after the editor workflow is ready.'));

let zoom = 100;
function applyZoom() {
  $('zoomValue').textContent = `${zoom}%`;
  $('documentPage').style.transform = `scale(${zoom / 100})`;
  $('documentPage').style.transformOrigin = 'top center';
}
$('zoomIn').addEventListener('click', () => { zoom = Math.min(140, zoom + 10); applyZoom(); });
$('zoomOut').addEventListener('click', () => { zoom = Math.max(70, zoom - 10); applyZoom(); });

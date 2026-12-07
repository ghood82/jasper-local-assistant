const byId = id => document.getElementById(id);
const show = message => { byId('status').textContent = message; };
async function request(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error || 'Extension unavailable');
  return result;
}
async function refresh() {
  const result = await request({ action: 'status' });
  byId('tabs').replaceChildren(...result.tabs.map(tab => {
    const option = document.createElement('option');
    option.value = tab.id;
    option.textContent = `${tab.title || 'Chat'} — ${tab.url}`;
    option.selected = tab.id === result.selectedTab;
    return option;
  }));
  show(result.status);
}
const run = work => work().catch(error => show(error.message));
byId('pair').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    await request({ action: 'pair', agentUrl: byId('agent').value, code: byId('code').value });
    byId('code').value = '';
    await refresh();
  });
});
byId('refresh').onclick = () => run(refresh);
byId('select').onclick = () => run(async () => {
  await request({ action: 'select', tabId: Number(byId('tabs').value), riskAck: byId('risk').checked });
  show('Tab selected. Confirm its destination in Jasper.');
});
byId('disconnect').onclick = () => run(async () => { await request({ action: 'disconnect' }); await refresh(); });
run(refresh);

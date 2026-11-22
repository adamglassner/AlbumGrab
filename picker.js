// Fallback folder chooser, opened in a normal tab if the side panel can't show the folder dialog.
document.getElementById('pick').addEventListener('click', async () => {
  const msg = document.getElementById('msg');
  try {
    const dir = await window.showDirectoryPicker({ id: 'albumgrab', mode: 'readwrite', startIn: 'pictures' });
    await agIdb.set('root', dir);
    await chrome.storage.local.set({ saveMode: 'folder', folderName: dir.name });
    chrome.runtime.sendMessage({ type: 'ag-folder-changed' }).catch(() => {});
    msg.textContent = `✓ Saving to “${dir.name}”. You can close this tab.`;
    setTimeout(() => window.close(), 1200);
  } catch (e) {
    if (e.name !== 'AbortError') msg.textContent = 'Could not use that folder: ' + e.message;
  }
});

// AlbumGrab background: opens the side panel when the toolbar icon is clicked.
// Browsers without side panel support get the same panel in a small window instead.
const hasSidePanel = !!(chrome.sidePanel && chrome.sidePanel.setPanelBehavior);

if (hasSidePanel) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else {
  chrome.action.onClicked.addListener(() => {
    chrome.windows.create({ url: 'panel.html?window=1', type: 'popup', width: 420, height: 860 });
  });
}

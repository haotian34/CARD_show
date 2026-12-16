const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cardPet', {
  getActiveCard: () => ipcRenderer.invoke('card:get-active'),
  listCards: () => ipcRenderer.invoke('card:list'),
  selectCard: (cardId) => ipcRenderer.send('card:select', cardId),
  toggleViewer: () => ipcRenderer.send('pet:toggle-viewer'),
  closeViewer: () => ipcRenderer.send('viewer:close'),
  openSwitcher: () => ipcRenderer.send('switcher:open'),
  closeSwitcher: () => ipcRenderer.send('switcher:close'),
  openContextMenu: () => ipcRenderer.send('pet:context-menu'),
  getPetPosition: () => ipcRenderer.invoke('pet:get-position'),
  dragMovePet: (x, y) => ipcRenderer.send('pet:drag-move', { x, y }),
  dragEndPet: () => ipcRenderer.send('pet:drag-end'),
  onViewerVisibility: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('viewer:visibility', listener);
    return () => ipcRenderer.removeListener('viewer:visibility', listener);
  },
  onPetViewerState: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('pet:viewer-state', listener);
    return () => ipcRenderer.removeListener('pet:viewer-state', listener);
  },
  onCardUpdated: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('card:updated', listener);
    return () => ipcRenderer.removeListener('card:updated', listener);
  },
  onSwitcherRefresh: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('switcher:refresh', listener);
    return () => ipcRenderer.removeListener('switcher:refresh', listener);
  },
});

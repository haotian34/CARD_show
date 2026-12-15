const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cardPet', {
  getActiveCard: () => ipcRenderer.invoke('card:get-active'),
  toggleViewer: () => ipcRenderer.send('pet:toggle-viewer'),
  closeViewer: () => ipcRenderer.send('viewer:close'),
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
});

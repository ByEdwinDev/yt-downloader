const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  chooseDownloadDir: () => ipcRenderer.invoke('choose-download-dir'),
  openDownloadDir: () => ipcRenderer.invoke('open-download-dir'),
  getVideoInfo: (url) => ipcRenderer.invoke('get-video-info', { url }),
  getPlaylistInfo: (url) => ipcRenderer.invoke('get-playlist-info', { url }),
  startDownload: (payload) => ipcRenderer.invoke('start-download', payload),
  pauseDownload: (id) => ipcRenderer.invoke('pause-download', { id }),
  onDownloadProgress: (callback) => {
    ipcRenderer.on('download-progress', (_event, data) => callback(data));
  },
  getSystemInfo: () => ipcRenderer.invoke('get-system-info'),
  checkYtDlpUpdate: () => ipcRenderer.invoke('check-ytdlp-update'),
  onYtDlpUpdateStatus: (callback) => {
    ipcRenderer.on('ytdlp-update-status', (_event, data) => callback(data));
  },
  onPotProviderStatus: (callback) => {
    ipcRenderer.on('pot-provider-status', (_event, data) => callback(data));
  },
  onYoutubeClientChanged: (callback) => {
    ipcRenderer.on('youtube-client-changed', (_event, data) => callback(data));
  },
});

'use strict';

/**
 * Context-isolated preload: the only bridge between renderer and main.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('api', {
  info: () => invoke('app:info'),
  openExternal: (url) => invoke('app:open-external', url),
  cloud: {
    state: () => invoke('cloud:state'),
    popup: () => invoke('cloud:popup'),
    checkUpdate: () => invoke('cloud:check-update'),
    setTelemetry: (enabled) => invoke('cloud:telemetry', enabled),
  },
  showItem: (target) => invoke('app:show-item', target),
  savePng: (bytes, suggestedPath, title) => invoke('app:save-png', bytes, suggestedPath, title),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },

  logo: {
    openDialog: () => invoke('logo:open-dialog'),
    openPath: (filePath) => invoke('logo:open-path', filePath),
    close: () => invoke('logo:close'),
    block: (index) => invoke('logo:block', index),
    replace: (index, rgba, options) => invoke('logo:replace', index, rgba, options),
    assignSize: (index, width, height, colorDepth) => invoke('logo:assign-size', index, width, height, colorDepth),
    candidates: (index) => invoke('logo:candidates', index),
    previewSize: (index, width, height, colorDepth) => invoke('logo:preview-size', index, width, height, colorDepth),
    save: (options) => invoke('logo:save', options),
    savePng: (bytes, suggestedName) => invoke('logo:save-png', bytes, suggestedName),
    sha: () => invoke('logo:sha'),
  },

  boot: {
    openDialog: () => invoke('boot:open-dialog'),
    openPath: (filePath) => invoke('boot:open-path', filePath),
    create: (rgba, width, height) => invoke('boot:create', rgba, width, height),
    save: () => invoke('boot:save'),
  },

  lk: {
    openDialog: () => invoke('lk:open-dialog'),
    openPath: (filePath) => invoke('lk:open-path', filePath),
    close: () => invoke('lk:close'),
    rescan: () => invoke('lk:rescan'),
    apply: (offsets, options) => invoke('lk:apply', offsets, options),
    verify: () => invoke('lk:verify'),
    restore: () => invoke('lk:restore'),
    payload: () => invoke('lk:payload'),
  },
});

// Each tab's page. momo's pages see `window.momoDesktop` when they run in the app, and turn
// desktop features on only then (static/js/desktop.js); the browser never has it. The app's
// own connect page (a local file) also gets `window.shell`, as the tab strip does.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("momoDesktop", {
  platform: process.platform,
  // Menu commands: "settings", "help".
  onCommand: (listener) => ipcRenderer.on("momo:command", (_event, name) => listener(name)),
  // The tab's link colour (a hex colour, or null), shown as a dot on its tab.
  setLink: (color) => ipcRenderer.send("momo:link", typeof color === "string" ? color : null),
  // The whole link state ({ color, colors, switches }) for the tab menu, and the menu's
  // changes back ({ color } or { kind, on }).
  setLinkState: (state) => ipcRenderer.send("momo:link-state", JSON.parse(JSON.stringify(state))),
  onLink: (listener) => ipcRenderer.on("momo:link", (_event, change) => listener(change)),
});

// momo's connect page only, and only its own messages (main.js checks the sender too).
const INVOKE = new Set(["connect:info", "connect:set", "connect:local", "connect:retry"]);
const SEND = new Set(["connect:cancel"]);
if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("shell", {
    platform: process.platform,
    invoke: (channel, data) => (INVOKE.has(channel) ? ipcRenderer.invoke(channel, data) : Promise.reject(new Error("Not allowed"))),
    send: (channel, data) => { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  });
}

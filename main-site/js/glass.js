// What is liquid glass here: the edge tray, the chat, the dialogs, and the
// pause screen and hint over the board. The board and side cards are content,
// so they stay plain.

import { startGlass } from "./glass-page.js";

startGlass({
  lens: [".tray-tab", ".tray .glass-btn", ".chat-btn", ".chat-panel", ".modal", ".board-overlay", ".gesture-hint"],
});

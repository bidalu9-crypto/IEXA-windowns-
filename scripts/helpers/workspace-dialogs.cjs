'use strict';

// Open the real top-bar controls, not the separate native folder picker.
// Scope each check to the open dialog so hidden/mobile controls cannot pass.
function workspaceDialogs(h) {
  const isOpen = dialog => h.read(`!!document.querySelector('${dialog}[open]')`);
  const visible = selector => h.read(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    const rect = node?.getBoundingClientRect();
    return !!rect && rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility === 'visible';
  })()`);
  async function open(button, dialog, children) {
    await h.until(() => visible(button), 'Visible top-bar control ' + button);
    await h.clickSelector(button);
    await h.until(() => visible(dialog + '[open]'), 'Opened ' + dialog);
    for (const child of children) {
      await h.until(() => visible(`${dialog}[open] ${child}`), `${child} visible in ${dialog}`);
    }
  }
  async function close(dialog) {
    if (!await isOpen(dialog)) return;
    await h.clickSelector(dialog + 'Close');
    await h.until(async () => !await isOpen(dialog), 'Closed ' + dialog);
  }
  return {
    openProject: () => open('#shellOpenProject', '#projectDialog', ['#filesPanel', '#workspaceSearchInput']),
    openTerminal: () => open('#shellTerminalBtn', '#terminalDialog', ['#terminalPanel', '#terminalOutput .xterm']),
    closeProject: () => close('#projectDialog'),
    closeTerminal: () => close('#terminalDialog'),
  };
}

module.exports = { workspaceDialogs };

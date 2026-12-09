const vscode = require('vscode');
function describe(a) {
  try { return JSON.stringify(a, (k, v) => (k === 'rootUri' || k === 'inputBox' ? undefined : v), 2).slice(0, 1500); } catch (e) { return String(a); }
}
exports.activate = (ctx) => {
  const out = vscode.window.createOutputChannel('gitpeek');
  ctx.subscriptions.push(vscode.commands.registerCommand('gitpeek.showInGraph', (...args) => {
    out.appendLine('args count: ' + args.length);
    args.forEach((a, i) => out.appendLine(`#${i}: ` + describe(a)));
    out.show(true);
    vscode.window.showInformationMessage('gitpeek spike: ' + args.length + ' args, see Output');
  }));
};

'use strict';

/**
 * 弹系统原生的「选择文件夹」对话框，把用户选的绝对路径拿回来。
 *
 * 为什么要绕一层 PowerShell：浏览器出于安全根本不给网页真实绝对路径，
 * `<input type="file" webkitdirectory>` 只能拿到相对路径，填不进 config.json。
 * 面板本身跑在本机，就借本机的 Windows 对话框来选——用户在桌面上点，
 * 路径由后端读临时文件拿，全程不经过浏览器。
 */

const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const IS_WIN = process.platform === 'win32';

function whichBin(bin) {
  try {
    // bin 走 argv 传给 which，不拼 shell 命令串，避免 bin 里的特殊字符被 shell 解释
    const out = execFileSync('which', [bin], { encoding: 'utf8', timeout: 3000 }).trim();
    return out.split(/\r?\n/)[0].trim();
  } catch {
    return '';
  }
}

/**
 * 把 PS1 模板里的 __XXX__ 占位换成值（值按 PowerShell 单引号字符串转义）。
 * 必须用函数式 replace：字符串式替换会把值里的 $&、$'、$$ 等当替换模式展开，
 * 路径/标题里带 $ 就会把脚本改坏甚至拼出别的内容。单趟正则替换还保证
 * 先填进去的值里即使含 __TITLE__ 字样也不会被后面一趟误替换。
 */
function fillPs1(template, values) {
  return template.replace(/__([A-Z]+)__/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key)
      ? String(values[key] == null ? '' : values[key]).replace(/'/g, "''")
      : match
  );
}

/**
 * Linux 下的选路径：用 zenity（GNOME/大多数发行版）或 kdialog（KDE）。
 * 桌面版 Linux 基本都有一个；纯服务器（没图形界面）必然没有，
 * 那种情况直接告诉用户「手粘路径」，别弹一个永远不出来的窗口。
 */
function linuxPick({ mode, title, startDir }) {
  const zenity = whichBin('zenity');
  const kdialog = whichBin('kdialog');
  if (!zenity && !kdialog) {
    return Promise.resolve({
      ok: false,
      error: '这台机器没有 zenity / kdialog，弹不出选择窗口。装一个（sudo apt install zenity）或者直接在输入框里手动粘路径',
    });
  }
  const start = startDir && fs.existsSync(startDir) ? startDir : '';
  const args = zenity
    ? ['--file-selection', '--title=' + title].concat(mode === 'dir' ? ['--directory'] : ['--file']).concat(start ? ['--filename=' + start + '/'] : [])
    : (mode === 'dir' ? ['--getexistingdirectory', start || '.'] : ['--getopenfilename', start || '.']).concat(['--title', title]);
  const bin = zenity || kdialog;
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 300000 }, (err, stdout, stderr) => {
      if (err) {
        const text = String(stderr || err.message || '').trim();
        if (err.code === 1 || err.killed || /cancel|取消/i.test(text)) {
          return resolve({ ok: true, path: '', cancelled: true });
        }
        return resolve({ ok: false, error: '选择窗口出错：' + ((text.split(/\r?\n/).filter(Boolean).pop() || '').slice(0, 140) || '未知原因') });
      }
      const picked = String(stdout || '').trim();
      resolve(picked ? { ok: true, path: picked } : { ok: true, path: '', cancelled: true });
    });
  });
}

const PS1 = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$outFile = '__OUT__'
$startDir = '__START__'
try {
  $form = New-Object System.Windows.Forms.Form
  $form.TopMost = $true
  $form.ShowInTaskbar = $false
  $form.FormBorderStyle = 'None'
  $form.Size = New-Object System.Drawing.Size(1, 1)
  $form.StartPosition = 'CenterScreen'
  $form.Opacity = 0
  $form.Show()
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = '选中包含 TShock.Server.exe 的文件夹'
  $dlg.ShowNewFolderButton = $false
  if ($startDir -and (Test-Path -LiteralPath $startDir)) { $dlg.SelectedPath = $startDir }
  if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
    [IO.File]::WriteAllText($outFile, $dlg.SelectedPath, (New-Object System.Text.UTF8Encoding($false)))
  } else {
    [IO.File]::WriteAllText($outFile, '', (New-Object System.Text.UTF8Encoding($false)))
  }
  $form.Close()
} catch {
  [IO.File]::WriteAllText($outFile, 'ERR:' + $_.Exception.Message, (New-Object System.Text.UTF8Encoding($false)))
}
`;

function pickFolder(dirs, startDir) {
  if (!IS_WIN) return linuxPick({ mode: 'dir', title: '选中包含 TShock.Server.dll 的文件夹', startDir });
  const outFile = path.join(dirs.data, 'pick-folder.tmp');
  const ps1File = path.join(dirs.data, 'pick-folder.ps1');
  try {
    fs.mkdirSync(dirs.data, { recursive: true });
  } catch {
    /* 目录已存在 */
  }
  const script = fillPs1(PS1, { OUT: outFile, START: String(startDir || '') });
  try {
    fs.writeFileSync(ps1File, script, 'utf8');
  } catch (e) {
    return Promise.resolve({ ok: false, error: '写不了临时脚本：' + e.message });
  }
  try {
    fs.unlinkSync(outFile);
  } catch {
    /* 没有旧文件 */
  }

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1File],
      { timeout: 300000, windowsHide: true },
      (err) => {
        let raw = '';
        try {
          raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim();
        } catch {
          raw = '';
        }
        const boom = () => {
          if (err && err.killed) return '选择窗口被关掉了或等太久超时了，再点一次就行';
          const errText = String((err && err.stderr) || '').trim();
          if (!errText) return '选择窗口被关掉了（也可能是被系统安全软件拦了），再点一次试试';
          const line = errText.split(/\r?\n/).filter(Boolean).pop() || errText;
          return '对话框出错：' + line.slice(0, 140);
        };
        if (!raw) {
          if (err) return resolve({ ok: false, error: boom() });
          return resolve({ ok: true, path: '', cancelled: true });
        }
        if (raw.startsWith('ERR:')) {
          return resolve({ ok: false, error: '对话框出错：' + raw.slice(4) });
        }
        resolve({ ok: true, path: raw });
      }
    );
  });
}

const PS1_FILE = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$outFile = '__OUT__'
$startDir = '__START__'
try {
  $form = New-Object System.Windows.Forms.Form
  $form.TopMost = $true
  $form.ShowInTaskbar = $false
  $form.FormBorderStyle = 'None'
  $form.Size = New-Object System.Drawing.Size(1, 1)
  $form.StartPosition = 'CenterScreen'
  $form.Opacity = 0
  $form.Show()
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  $dlg.Title = '__TITLE__'
  $dlg.Filter = '__FILTER__'
  $dlg.CheckFileExists = $true
  if ($startDir -and (Test-Path -LiteralPath $startDir)) { $dlg.InitialDirectory = $startDir }
  if ($dlg.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
    [IO.File]::WriteAllText($outFile, $dlg.FileName, (New-Object System.Text.UTF8Encoding($false)))
  } else {
    [IO.File]::WriteAllText($outFile, '', (New-Object System.Text.UTF8Encoding($false)))
  }
  $form.Close()
} catch {
  [IO.File]::WriteAllText($outFile, 'ERR:' + $_.Exception.Message, (New-Object System.Text.UTF8Encoding($false)))
}
`;

/** 选一个文件（目前只给「选 AI 引擎压缩包」用），返回绝对路径 */
function pickFile(dirs, startDir, opts) {
  opts = opts || {};
  if (!IS_WIN) return linuxPick({ mode: 'file', title: String(opts.title || '选一个文件'), startDir });
  const outFile = path.join(dirs.data, 'pick-file.tmp');
  const ps1File = path.join(dirs.data, 'pick-file.ps1');
  try {
    fs.mkdirSync(dirs.data, { recursive: true });
    const script = fillPs1(PS1_FILE, {
      OUT: outFile,
      START: String(startDir || ''),
      TITLE: String(opts.title || '选一个文件'),
      FILTER: String(opts.filter || '所有文件 (*.*)|*.*'),
    });
    fs.writeFileSync(ps1File, script, 'utf8');
    fs.unlinkSync(outFile);
  } catch (e) {
    return Promise.resolve({ ok: false, error: '写不了临时脚本：' + e.message });
  }
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1File],
      { timeout: 300000, windowsHide: true },
      (err) => {
        let raw = '';
        try {
          raw = fs.readFileSync(outFile, 'utf8').replace(/^\uFEFF/, '').trim();
        } catch {
          raw = '';
        }
        if (!raw) {
          if (err && err.killed) return resolve({ ok: false, error: '选择窗口超时了，再点一次' });
          return resolve(err ? { ok: false, error: '选择窗口出错：' + String((err && err.stderr) || '').slice(0, 140) } : { ok: true, path: '', cancelled: true });
        }
        if (raw.startsWith('ERR:')) return resolve({ ok: false, error: '对话框出错：' + raw.slice(4) });
        resolve({ ok: true, path: raw });
      }
    );
  });
}

module.exports = { pickFolder, pickFile };

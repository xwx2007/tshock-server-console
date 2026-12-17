/* 语言包 K：补齐碎片文案、标题、默认实例名与相对时间（zh-TW / en / ru） */
(function () {
  var D = (window.PlazaI18N_DICT = window.PlazaI18N_DICT || {});
  function add(code, obj) {
    var t = D[code] || (D[code] = {});
    for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) t[k] = obj[k];
  }

  add('en', {
    'TShock 主服': 'TShock Main',
    '{s} · TShock {n}': '{s} · TShock {n}',
    '{s} · 原版 {n}': '{s} · Vanilla {n}',
    'tshock/config.json 可读': 'tshock/config.json readable',
    '/playing　或　/save': '/playing or /save',
    '人现在在线 · {n} 个采样点 · 峰值 {n} 人': 'players online · {n} samples · peak {n}',
    '/ ? 人': '/ ? players',
    '/ {n} 人': '/ {n} players',
    '{n} 天前': '{n} days ago',
    '{n} 小时前': '{n} h ago',
    '{n} 分钟前': '{n} min ago',
    '{n} 秒前': '{n} s ago',
    '刚刚': 'just now',
    '昨天': 'yesterday',
    '前天': '2 days ago',
    '（专用网络那一栏要打勾），不然地址对了也连不上。 如果朋友还是连不上，去「设置」页看自检里的「REST 端口 / 游戏服务器」两项是不是都绿了。': '(tick the Private networks box), otherwise the address alone will not connect. If friends still cannot connect, check that "REST port / Game server" are both green in Settings → self-check.',
    '上次 {s} · 下次 {s} · {s}': 'Last {s} · next {s} · {s}',
    '{s} · Key 尾号 {s}': '{s} · key ending {s}',
    '这轮一个能用的都没有': 'none usable this round',
    '这个网关没有一个模型能回话': 'No model on this gateway can reply',
    '测完了：{n} 个能用 / 共 {n}': 'Done: {n} usable / {n} total',
    '收起': 'Collapse',
    '下面这些命令发给': 'These buttons send to',
    '这些操作发给': 'These actions target',
    '这个输入框发给': 'This input sends to',
    '点“执行”会把命令发给': 'Clicking "Run" sends the command to',
    '换服务器': 'Switch server',
    '执行对象：': 'Target:',
    '端口 {n}': 'Port {n}',
    '本机自己进就用上面这个；同一个 WiFi 的朋友，等下面「局域网联机」卡读出内网地址再发那个。': 'Use the address above on this PC; friends on the same WiFi should use the LAN IP shown in the "LAN play" card below.'
  });

  add('zh-TW', {
    'TShock 主服': 'TShock 主服',
    'tshock/config.json 可读': 'tshock/config.json 可讀',
    '/playing　或　/save': '/playing 或 /save',
    '人现在在线 · {n} 个采样点 · 峰值 {n} 人': '人現在線上 · {n} 個取樣點 · 峰值 {n} 人',
    '/ {n} 人': '/ {n} 人',
    '{n} 天前': '{n} 天前',
    '{n} 小时前': '{n} 小時前',
    '{n} 分钟前': '{n} 分鐘前',
    '{n} 秒前': '{n} 秒前',
    '刚刚': '剛剛',
    '昨天': '昨天',
    '前天': '前天',
    '（专用网络那一栏要打勾），不然地址对了也连不上。 如果朋友还是连不上，去「设置」页看自检里的「REST 端口 / 游戏服务器」两项是不是都绿了。': '（專用網路那一欄要打勾），不然位址對了也連不上。 如果朋友還是連不上，去「設定」頁看自檢裡的「REST 埠 / 遊戲伺服器」兩項是不是都綠了。',
    '上次 {s} · 下次 {s} · {s}': '上次 {s} · 下次 {s} · {s}',
    '{s} · Key 尾号 {s}': '{s} · Key 尾號 {s}',
    '这轮一个能用的都没有': '這輪一個能用的都沒有',
    '这个网关没有一个模型能回话': '這個閘道沒有一個模型能回話',
    '测完了：{n} 个能用 / 共 {n}': '測完了：{n} 個能用 / 共 {n}',
    '收起': '收起',
    '下面这些命令发给': '下面這些命令發給',
    '这些操作发给': '這些操作發給',
    '这个输入框发给': '這個輸入框發給',
    '点“执行”会把命令发给': '點「執行」會把命令發給',
    '换服务器': '換伺服器',
    '执行对象：': '執行對象：',
    '端口 {n}': '連接埠 {n}',
    '本机自己进就用上面这个；同一个 WiFi 的朋友，等下面「局域网联机」卡读出内网地址再发那个。': '本機自己進就用上面這個；同一個 WiFi 的朋友，等下面「區域網路聯機」卡讀出內網位址再發那個。'
  });

  add('ru', {
    'TShock 主服': 'TShock Main',
    '{s} · TShock {n}': '{s} · TShock {n}',
    '{s} · 原版 {n}': '{s} · Vanilla {n}',
    'tshock/config.json 可读': 'tshock/config.json доступен для чтения',
    '/playing　或　/save': '/playing или /save',
    '人现在在线 · {n} 个采样点 · 峰值 {n} 人': 'игроков онлайн · замеров: {n} · пик {n}',
    '/ ? 人': '/ ? игроков',
    '/ {n} 人': '/ {n} игроков',
    '{n} 天前': '{n} дн. назад',
    '{n} 小时前': '{n} ч назад',
    '{n} 分钟前': '{n} мин назад',
    '{n} 秒前': '{n} с назад',
    '刚刚': 'только что',
    '昨天': 'вчера',
    '前天': '2 дня назад',
    '（专用网络那一栏要打勾），不然地址对了也连不上。 如果朋友还是连不上，去「设置」页看自检里的「REST 端口 / 游戏服务器」两项是不是都绿了。': '(отметьте галочку «Частные сети»), иначе адрес не поможет. Если друзья всё равно не заходят, проверьте на вкладке «Настройки», что пункты «Порт REST / Игровой сервер» оба зелёные.',
    '上次 {s} · 下次 {s} · {s}': 'Последний {s} · следующий {s} · {s}',
    '{s} · Key 尾号 {s}': '{s} · ключ …{s}',
    '这轮一个能用的都没有': 'в этом круге нет рабочих',
    '这个网关没有一个模型能回话': 'Ни одна модель на этом шлюзе не отвечает',
    '测完了：{n} 个能用 / 共 {n}': 'Готово: рабочих {n} / всего {n}',
    '收起': 'Свернуть',
    '下面这些命令发给': 'Эти команды уходят на',
    '这些操作发给': 'Эти действия применяются к',
    '这个输入框发给': 'Это поле отправляет на',
    '点“执行”会把命令发给': 'Кнопка «Выполнить» отправит команду на',
    '换服务器': 'Сменить сервер',
    '执行对象：': 'Цель:',
    '端口 {n}': 'Порт {n}',
    '本机自己进就用上面这个；同一个 WiFi 的朋友，等下面「局域网联机」卡读出内网地址再发那个。': 'На этом ПК заходите по адресу выше; друзьям в той же Wi-Fi сети отправьте локальный IP из карточки «Игра по локальной сети» ниже.'
  });
})();
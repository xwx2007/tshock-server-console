'use strict';
/* ============================================================================
 * charadmin.js — 角色与世界管理（独立前端模块，只新增本文件）
 *
 * 挂载方式（父任务在 app.js / index.html 里接，本文件不改它们）：
 *   1) index.html 在 app.js 之后加：
 *        <script defer src="/charadmin.js?v=1"></script>
 *      （放 i18n.js 前后都行；本文件自带词典注册 + tt() 兜底，
 *        且会在语言包懒加载后重新注册，不会被 i18n-a.js 等覆盖掉。）
 *   2) app.js 的 NAV 加一项、render() 的 switch 加一支：
 *        { id: 'charadmin', title: '经济与区域', sub: '经济 / 区域 / 传送点 / 角色数值', ico: 'players' }
 *        case 'charadmin': return await window.CharAdmin.render(view);
 *      也可以挂到任意容器：window.CharAdmin.mount(document.querySelector('#x'))
 *   3) 复用 app.js 的全局 api()/esc()/toast()/confirmDialog()/itemDisplayName()
 *      与 style.css 的 .card/.btn/.field/.tag/.hpbar/.inv-grid/.slot 等类；
 *      app.js 不在时有最小兜底（fetch + 自带 esc），但参观模式拦截靠 app.js 的 api()。
 *
 * 收起规则：整卡默认收起（.card.is-collapsed + data-c-col-ready=1 避开
 *   app.js 的 applyCardCollapse 双重切换，自己记 localStorage
 *   'plaza.charadmin.collapsed'，用户展开过才记住展开）；卡内每一项
 *   （每个角色 / 每条经济账户 / 每条管理记录）用 <details> 默认收起。
 *   经济与各管理分类在第一次展开时才发请求（懒加载）。
 *
 * API 约定（请求体统一带 syncAllMachines:boolean 与 machineIds:string[]）：
 *   GET  /api/charadmin/characters
 *        -> { ok, characters:[{ id,name,account,group,online,ip,uuid,home,
 *               tempGroup,position:{x,y}|"x,y", hp,maxHp, mp,maxMp（别名
 *               mana/maxMana 也认）, balance,
 *               inventory:[{slot,netID|id,name,stack,prefix}],
 *               armor/dyes/misc/piggy/safe/void: 同上（有才显示）,
 *               fields:{任意角色字段} }],
 *             machines:[{id,name,online}], world:{name,time,...},
 *             buffs:[{id,name}], warps:[{name}] }   // data 包一层也认
 *   POST /api/charadmin/character/update
 *        { id,name,account, changes:{ hp,maxHp,mp,maxMp,
 *            fields:{...}, inventory:[{section,slot,netID,name,stack,prefix}] },
 *          syncAllMachines, machineIds }
 *   POST /api/charadmin/online/action
 *        { action:'heal'|'mana'|'buff'|'clearBuffs'|'godmode'|'teleport',
 *          player, account, buffId, buffName, duration（秒）,
 *          enabled（godmode）, targetType:'player'|'warp'|'home'|'spawn'|'xy',
 *          target, x, y, syncAllMachines, machineIds }
 *   GET  /api/charadmin/economy
 *        -> { ok, currency, accounts:[{id,name,account,balance}] }
 *   POST /api/charadmin/economy
 *        { action:'set'|'add'|'subtract'|'transfer', id,name,account,
 *          amount, to, syncAllMachines, machineIds }
 *   GET  /api/charadmin/manage/:kind
 *        kind ∈ regions|houses|warps|bans|homes|ips|uuids|tempgroups
 *        -> { ok, items:[{id, ...字段}] }
 *        bans 分页：?page=1&pageSize=50（page=last 跳末页），回
 *        { items, total, page, pageSize, totalPages, hasMore }
 *   POST /api/charadmin/manage/:kind
 *        { action:'create'|'update'|'delete', id, item:{...字段},
 *          syncAllMachines, machineIds }
 *   POST /api/charadmin/world
 *        { action:'time'|'bloodmoon'|'eclipse'|'rain'|'slimeRain'|'sandstorm'|
 *                 'lanternNight'|'party'|'invasion'|'boss'|'meteor'|'butcher'|
 *                 'settle'|'save'|'autosave'|'difficulty'|'wind',
 *          value, enabled, syncAllMachines, machineIds }
 *   所有 POST 返回 { ok, error?, note?, warning? } 即可；ok 后前端自动重拉对应列表。
 *   请求体另带 syncAll（与 syncAllMachines 同值）兼容后端已有字段名。
 *
 * i18n：走现有机制——简体中文原文作 key，DOM 扫描替换 title/placeholder/
 *   文本节点；动态文案用本文件 tt(中文原文)（先查内嵌词典、再查
 *   window.PlazaI18N.t，带 {n}/{s} 占位）。下方 CA_I18N_ROWS 每行 =
 *   [简中key, 繁中, 英文, 俄, 西, 法, 德, 葡, 韩, 越]，加载时注册进
 *   window.PlazaI18N_DICT（Object.assign 合并，不覆盖已有词条的同名 key
 *   除非值相同——新 key 清单见交付汇报；要进 check-i18n 的对齐检查，
 *   把这些行搬进一个新的 i18n-*.js 并登记到 i18n.js 的 DICT_FILES 即可，
 *   本文件注册逻辑可保留作兜底）。
 * ========================================================================== */
(function () {
  var root = typeof window !== 'undefined' ? window : globalThis;

  /* ---------------- i18n 词典（简中原文为 key） ---------------- */
  var CA_LANGS = ['zh-TW', 'en', 'ru', 'es', 'fr', 'de', 'pt', 'ko', 'vi'];
  var CA_I18N_ROWS = [
    ['经济与区域', '經濟與區域', 'Economy & regions', 'Экономика и регионы', 'Economía y regiones', 'Économie et régions', 'Wirtschaft & Regionen', 'Economia e regiões', '경제와 지역', 'Kinh tế & khu vực'],
    ['经济 / 区域 / 传送点 / 角色数值', '經濟 / 區域 / 傳送點 / 角色數值', 'Economy / regions / warps / character stats', 'Экономика / регионы / варпы / характеристики', 'Economía / regiones / warps / estadísticas', 'Économie / régions / warps / statistiques', 'Wirtschaft / Regionen / Warps / Charakterwerte', 'Economia / regiões / warps / atributos', '경제 / 지역 / 워프 / 캐릭터 수치', 'Kinh tế / khu vực / warp / chỉ số nhân vật'],
    ['同步全部机器', '同步全部機器', 'Sync to all machines', 'Синхронизировать на все машины', 'Sincronizar en todas las máquinas', 'Synchroniser sur toutes les machines', 'Auf alle Maschinen synchronisieren', 'Sincronizar em todas as máquinas', '모든 머신에 동기화', 'Đồng bộ mọi máy'],
    ['勾选后，本页每次保存都会同步到全部机器；也可以只勾下面几台。', '勾選後，本頁每次儲存都會同步到全部機器；也可以只勾下面幾台。', 'When checked, every save on this page syncs to all machines; or pick only some below.', 'Если включено, каждое сохранение на этой странице синхронизируется на все машины; можно выбрать только некоторые ниже.', 'Si está marcado, cada guardado de esta página se sincroniza en todas las máquinas; o elige solo algunas abajo.', 'Si coché, chaque enregistrement de cette page se synchronise sur toutes les machines ; ou choisissez-en quelques-unes ci-dessous.', 'Wenn aktiviert, wird jedes Speichern auf dieser Seite auf alle Maschinen synchronisiert; oder unten nur einige auswählen.', 'Marcado, cada salvamento desta página sincroniza em todas as máquinas; ou escolha só algumas abaixo.', '체크하면 이 페이지의 모든 저장이 모든 머신에 동기화됩니다. 아래에서 일부만 고를 수도 있습니다.', 'Khi bật, mọi lần lưu ở trang này sẽ đồng bộ mọi máy; hoặc chỉ chọn vài máy bên dưới.'],
    ['本机', '本機', 'This machine', 'Эта машина', 'Esta máquina', 'Cette machine', 'Diese Maschine', 'Esta máquina', '이 머신', 'Máy này'],
    ['搜索角色 / 账号', '搜尋角色 / 帳號', 'Search character / account', 'Поиск персонажа / аккаунта', 'Buscar personaje / cuenta', 'Rechercher personnage / compte', 'Charakter / Konto suchen', 'Buscar personagem / conta', '캐릭터 / 계정 검색', 'Tìm nhân vật / tài khoản'],
    ['只看在线', '只看線上', 'Online only', 'Только онлайн', 'Solo en línea', 'En ligne uniquement', 'Nur online', 'Só online', '온라인만', 'Chỉ trực tuyến'],
    ['共 {n} 个角色', '共 {n} 個角色', '{n} characters', 'Персонажей: {n}', '{n} personajes', '{n} personnages', '{n} Charaktere', '{n} personagens', '캐릭터 {n}개', '{n} nhân vật'],
    ['没有读到角色数据', '沒有讀到角色資料', 'No character data loaded', 'Данные персонажей не загружены', 'Sin datos de personajes', 'Aucune donnée de personnage', 'Keine Charakterdaten geladen', 'Sem dados de personagens', '캐릭터 데이터를 읽지 못함', 'Chưa đọc được dữ liệu nhân vật'],
    ['在线', '線上', 'Online', 'Онлайн', 'En línea', 'En ligne', 'Online', 'Online', '온라인', 'Trực tuyến'],
    ['离线', '離線', 'Offline', 'Офлайн', 'Sin conexión', 'Hors ligne', 'Offline', 'Offline', '오프라인', 'Ngoại tuyến'],
    ['生命', '生命', 'Health', 'Здоровье', 'Vida', 'Vie', 'Gesundheit', 'Vida', '체력', 'Máu'],
    ['魔力', '魔力', 'Mana', 'Мана', 'Maná', 'Mana', 'Mana', 'Mana', '마나', 'Mana'],
    ['当前生命', '目前生命', 'Current HP', 'Текущее HP', 'Vida actual', 'Vie actuelle', 'Aktuelle HP', 'Vida atual', '현재 체력', 'Máu hiện tại'],
    ['生命上限', '生命上限', 'Max HP', 'Макс. HP', 'Vida máxima', 'Vie max', 'Max. HP', 'Vida máxima', '최대 체력', 'Máu tối đa'],
    ['当前魔力', '目前魔力', 'Current MP', 'Текущее MP', 'Maná actual', 'Mana actuel', 'Aktuelle MP', 'Mana atual', '현재 마나', 'Mana hiện tại'],
    ['魔力上限', '魔力上限', 'Max MP', 'Макс. MP', 'Maná máximo', 'Mana max', 'Max. MP', 'Mana máximo', '최대 마나', 'Mana tối đa'],
    ['保存数值', '儲存數值', 'Save values', 'Сохранить значения', 'Guardar valores', 'Enregistrer les valeurs', 'Werte speichern', 'Salvar valores', '수치 저장', 'Lưu giá trị'],
    ['回满生命', '回滿生命', 'Full heal', 'Полное лечение', 'Curación total', 'Soin complet', 'Voll heilen', 'Cura total', '체력 회복', 'Hồi đầy máu'],
    ['回满魔力', '回滿魔力', 'Full mana', 'Полная мана', 'Maná total', 'Mana plein', 'Volles Mana', 'Mana total', '마나 회복', 'Hồi đầy mana'],
    ['在线操作', '線上操作', 'Online actions', 'Действия онлайн', 'Acciones en línea', 'Actions en ligne', 'Online-Aktionen', 'Ações online', '온라인 조작', 'Thao tác trực tuyến'],
    ['玩家离线时在线操作用不了，先让他进游戏。', '玩家離線時線上操作用不了，先讓他進遊戲。', 'Online actions need the player in game first.', 'Действия онлайн требуют, чтобы игрок был в игре.', 'Las acciones en línea requieren que el jugador esté en el juego.', 'Les actions en ligne exigent que le joueur soit en jeu.', 'Online-Aktionen erfordern, dass der Spieler im Spiel ist.', 'Ações online exigem o jogador no jogo.', '온라인 조작은 플레이어가 게임에 접속해야 합니다.', 'Thao tác trực tuyến cần người chơi vào game trước.'],
    ['增益效果', '增益效果', 'Buff', 'Бафф', 'Buff', 'Buff', 'Buff', 'Buff', '버프', 'Buff'],
    ['持续秒数', '持續秒數', 'Duration (seconds)', 'Длительность (сек)', 'Duración (segundos)', 'Durée (secondes)', 'Dauer (Sekunden)', 'Duração (segundos)', '지속 시간(초)', 'Thời lượng (giây)'],
    ['给增益', '給增益', 'Apply buff', 'Дать бафф', 'Aplicar buff', 'Appliquer le buff', 'Buff geben', 'Aplicar buff', '버프 적용', 'Áp buff'],
    ['清除增益', '清除增益', 'Clear buffs', 'Снять баффы', 'Quitar buffs', 'Retirer les buffs', 'Buffs entfernen', 'Remover buffs', '버프 제거', 'Xóa buff'],
    ['无敌', '無敵', 'Godmode', 'Бессмертие', 'Modo dios', 'Mode dieu', 'Gottmodus', 'Modo deus', '무적', 'Bất tử'],
    ['开启无敌', '開啟無敵', 'Enable godmode', 'Включить бессмертие', 'Activar modo dios', 'Activer le mode dieu', 'Gottmodus an', 'Ativar modo deus', '무적 켜기', 'Bật bất tử'],
    ['关闭无敌', '關閉無敵', 'Disable godmode', 'Выключить бессмертие', 'Desactivar modo dios', 'Désactiver le mode dieu', 'Gottmodus aus', 'Desativar modo deus', '무적 끄기', 'Tắt bất tử'],
    ['传送', '傳送', 'Teleport', 'Телепорт', 'Teletransporte', 'Téléportation', 'Teleportieren', 'Teletransporte', '텔레포트', 'Dịch chuyển'],
    ['传送到玩家', '傳送到玩家', 'Teleport to player', 'Телепорт к игроку', 'Teletransportar a jugador', 'Téléporter vers un joueur', 'Zu Spieler teleportieren', 'Teletransportar para jogador', '플레이어에게 이동', 'Dịch chuyển tới người chơi'],
    ['传送到传送点', '傳送到傳送點', 'Teleport to warp', 'Телепорт к точке', 'Teletransportar a warp', 'Téléporter vers un warp', 'Zu Warp teleportieren', 'Teletransportar para warp', '워프 지점으로 이동', 'Dịch chuyển tới điểm warp'],
    ['传送回家', '傳送回家', 'Teleport home', 'Телепорт домой', 'Teletransportar a casa', 'Téléporter à la maison', 'Nach Hause teleportieren', 'Teletransportar para casa', '집으로 이동', 'Dịch chuyển về nhà'],
    ['传送到出生点', '傳送到出生點', 'Teleport to spawn', 'Телепорт к спавну', 'Teletransportar al spawn', 'Téléporter au spawn', 'Zum Spawn teleportieren', 'Teletransportar para o spawn', '스폰으로 이동', 'Dịch chuyển tới điểm hồi sinh'],
    ['传送到坐标', '傳送到座標', 'Teleport to coordinates', 'Телепорт по координатам', 'Teletransportar a coordenadas', 'Téléporter aux coordonnées', 'Zu Koordinaten teleportieren', 'Teletransportar para coordenadas', '좌표로 이동', 'Dịch chuyển tới tọa độ'],
    ['坐标 X', '座標 X', 'X coordinate', 'Координата X', 'Coordenada X', 'Coordonnée X', 'X-Koordinate', 'Coordenada X', 'X 좌표', 'Tọa độ X'],
    ['坐标 Y', '座標 Y', 'Y coordinate', 'Координата Y', 'Coordenada Y', 'Coordonnée Y', 'Y-Koordinate', 'Coordenada Y', 'Y 좌표', 'Tọa độ Y'],
    ['背包格子', '背包格子', 'Inventory slots', 'Слоты инвентаря', 'Casillas del inventario', 'Cases de l’inventaire', 'Inventarplätze', 'Espaços do inventário', '인벤토리 칸', 'Ô túi đồ'],
    ['点一个格子，在下面改物品 / 数量 / 前缀，改完保存。空格子填物品就能放进去。', '點一個格子，在下面改物品 / 數量 / 前綴，改完儲存。空格子填物品就能放進去。', 'Click a slot, edit item / stack / prefix below, then save. Fill an empty slot to place an item.', 'Нажмите слот, измените предмет / количество / префикс ниже и сохраните. Заполните пустой слот, чтобы положить предмет.', 'Haz clic en una casilla, edita objeto / cantidad / prefijo abajo y guarda. Rellena una casilla vacía para poner un objeto.', 'Cliquez sur une case, modifiez objet / quantité / préfixe ci-dessous, puis enregistrez. Remplissez une case vide pour y mettre un objet.', 'Platz anklicken, unten Gegenstand / Anzahl / Präfix ändern und speichern. Leeren Platz ausfüllen, um etwas hineinzulegen.', 'Clique num espaço, edite item / quantidade / prefixo abaixo e salve. Preencha um espaço vazio para colocar um item.', '칸을 눌러 아래에서 아이템 / 수량 / 접두사를 고치고 저장하세요. 빈 칸에 채우면 아이템이 들어갑니다.', 'Bấm một ô, sửa vật phẩm / số lượng / tiền tố bên dưới rồi lưu. Điền ô trống để đặt vật phẩm.'],
    ['装备栏', '裝備欄', 'Armor', 'Броня', 'Armadura', 'Armure', 'Rüstung', 'Armadura', '장비', 'Giáp'],
    ['染料栏', '染料欄', 'Dyes', 'Красители', 'Tintes', 'Teintures', 'Farbstoffe', 'Corantes', '염료', 'Thuốc nhuộm'],
    ['杂物栏', '雜物欄', 'Misc slots', 'Разное', 'Varios', 'Divers', 'Sonstiges', 'Diversos', '기타 칸', 'Ô linh tinh'],
    ['存钱罐', '存錢罐', 'Piggy bank', 'Копилка', 'Alcancía', 'Tirelire', 'Sparschwein', 'Cofrinho', '돼지저금통', 'Heo đất'],
    ['保险箱', '保險箱', 'Safe', 'Сейф', 'Caja fuerte', 'Coffre-fort', 'Tresor', 'Cofre', '금고', 'Két sắt'],
    ['虚空袋', '虛空袋', 'Void bag', 'Сумка пустоты', 'Bolsa del vacío', 'Sac du vide', 'Leerenbeutel', 'Bolsa do vazio', '공허 가방', 'Túi hư không'],
    ['空格', '空格', 'Empty slot', 'Пустой слот', 'Casilla vacía', 'Case vide', 'Leerer Platz', 'Espaço vazio', '빈 칸', 'Ô trống'],
    ['第 {n} 格', '第 {n} 格', 'Slot {n}', 'Слот {n}', 'Casilla {n}', 'Case {n}', 'Platz {n}', 'Espaço {n}', '{n}번 칸', 'Ô {n}'],
    ['物品（英文名或数字 ID）', '物品（英文名或數字 ID）', 'Item (English name or numeric ID)', 'Предмет (англ. имя или ID)', 'Objeto (nombre en inglés o ID)', 'Objet (nom anglais ou ID)', 'Gegenstand (engl. Name oder ID)', 'Item (nome em inglês ou ID)', '아이템(영문명 또는 숫자 ID)', 'Vật phẩm (tên tiếng Anh hoặc ID)'],
    ['数量', '數量', 'Stack', 'Количество', 'Cantidad', 'Quantité', 'Anzahl', 'Quantidade', '수량', 'Số lượng'],
    ['前缀 ID', '前綴 ID', 'Prefix ID', 'ID префикса', 'ID de prefijo', 'ID de préfixe', 'Präfix-ID', 'ID do prefixo', '접두사 ID', 'ID tiền tố'],
    ['保存这一格', '儲存這一格', 'Save this slot', 'Сохранить слот', 'Guardar esta casilla', 'Enregistrer cette case', 'Diesen Platz speichern', 'Salvar este espaço', '이 칸 저장', 'Lưu ô này'],
    ['清空这一格', '清空這一格', 'Clear this slot', 'Очистить слот', 'Vaciar esta casilla', 'Vider cette case', 'Diesen Platz leeren', 'Limpar este espaço', '이 칸 비우기', 'Xóa ô này'],
    ['先点一个格子', '先點一個格子', 'Pick a slot first', 'Сначала выберите слот', 'Elige primero una casilla', 'Choisissez d’abord une case', 'Zuerst einen Platz wählen', 'Escolha um espaço primeiro', '먼저 칸을 선택하세요', 'Chọn một ô trước'],
    ['角色字段', '角色欄位', 'Character fields', 'Поля персонажа', 'Campos del personaje', 'Champs du personnage', 'Charakterfelder', 'Campos do personagem', '캐릭터 필드', 'Trường nhân vật'],
    ['角色名', '角色名', 'Character name', 'Имя персонажа', 'Nombre del personaje', 'Nom du personnage', 'Charaktername', 'Nome do personagem', '캐릭터 이름', 'Tên nhân vật'],
    ['账号', '帳號', 'Account', 'Аккаунт', 'Cuenta', 'Compte', 'Konto', 'Conta', '계정', 'Tài khoản'],
    ['用户组', '使用者群組', 'Group', 'Группа', 'Grupo', 'Groupe', 'Gruppe', 'Grupo', '그룹', 'Nhóm'],
    ['临时组', '臨時組', 'Temporary group', 'Временная группа', 'Grupo temporal', 'Groupe temporaire', 'Temporäre Gruppe', 'Grupo temporário', '임시 그룹', 'Nhóm tạm thời'],
    ['家', '家', 'Home', 'Дом', 'Casa', 'Maison', 'Zuhause', 'Casa', '집', 'Nhà'],
    ['坐标', '座標', 'Position', 'Позиция', 'Posición', 'Position', 'Position', 'Posição', '좌표', 'Vị trí'],
    ['保存字段', '儲存欄位', 'Save fields', 'Сохранить поля', 'Guardar campos', 'Enregistrer les champs', 'Felder speichern', 'Salvar campos', '필드 저장', 'Lưu trường'],
    ['经济余额', '經濟餘額', 'Economy balances', 'Балансы экономики', 'Saldos de economía', 'Soldes économiques', 'Wirtschaftsguthaben', 'Saldos da economia', '경제 잔액', 'Số dư kinh tế'],
    ['搜索账户', '搜尋帳戶', 'Search accounts', 'Поиск счетов', 'Buscar cuentas', 'Rechercher des comptes', 'Konten suchen', 'Buscar contas', '계정 검색', 'Tìm tài khoản'],
    ['余额', '餘額', 'Balance', 'Баланс', 'Saldo', 'Solde', 'Guthaben', 'Saldo', '잔액', 'Số dư'],
    ['金额', '金額', 'Amount', 'Сумма', 'Cantidad', 'Montant', 'Betrag', 'Valor', '금액', 'Số tiền'],
    ['设为', '設為', 'Set to', 'Установить', 'Establecer', 'Définir à', 'Setzen auf', 'Definir para', '설정', 'Đặt thành'],
    ['增加', '增加', 'Add', 'Добавить', 'Añadir', 'Ajouter', 'Hinzufügen', 'Adicionar', '추가', 'Cộng'],
    ['扣除', '扣除', 'Subtract', 'Вычесть', 'Restar', 'Soustraire', 'Abziehen', 'Subtrair', '차감', 'Trừ'],
    ['转账给', '轉帳給', 'Transfer to', 'Перевести', 'Transferir a', 'Transférer à', 'Überweisen an', 'Transferir para', '송금 대상', 'Chuyển cho'],
    ['转账', '轉帳', 'Transfer', 'Перевод', 'Transferir', 'Transférer', 'Überweisen', 'Transferir', '송금', 'Chuyển tiền'],
    ['没有读到经济账户', '沒有讀到經濟帳戶', 'No economy accounts loaded', 'Счета экономики не загружены', 'Sin cuentas de economía', 'Aucun compte économique', 'Keine Wirtschaftskonten geladen', 'Sem contas de economia', '경제 계정을 읽지 못함', 'Chưa đọc được tài khoản kinh tế'],
    ['区域', '區域', 'Regions', 'Регионы', 'Regiones', 'Régions', 'Regionen', 'Regiões', '지역', 'Khu vực'],
    ['房屋', '房屋', 'Houses', 'Дома', 'Casas', 'Maisons', 'Häuser', 'Casas', '주택', 'Nhà ở'],
    ['传送点', '傳送點', 'Warps', 'Точки телепорта', 'Warps', 'Warps', 'Warps', 'Warps', '워프 지점', 'Điểm warp'],
    ['封禁', '封禁', 'Bans', 'Баны', 'Baneos', 'Bannissements', 'Sperren', 'Banimentos', '차단', 'Cấm'],
    ['家的位置', '家的位置', 'Homes', 'Дома игроков', 'Casas de jugadores', 'Maisons des joueurs', 'Spielerhäuser', 'Casas dos jogadores', '플레이어 집', 'Nhà người chơi'],
    ['IP 名单', 'IP 名單', 'IP list', 'Список IP', 'Lista de IP', 'Liste d’IP', 'IP-Liste', 'Lista de IPs', 'IP 목록', 'Danh sách IP'],
    ['UUID 名单', 'UUID 名單', 'UUID list', 'Список UUID', 'Lista de UUID', 'Liste d’UUID', 'UUID-Liste', 'Lista de UUIDs', 'UUID 목록', 'Danh sách UUID'],
    ['临时组管理', '臨時組管理', 'Temporary groups', 'Временные группы', 'Grupos temporales', 'Groupes temporaires', 'Temporäre Gruppen', 'Grupos temporários', '임시 그룹 관리', 'Nhóm tạm thời'],
    ['名称', '名稱', 'Name', 'Название', 'Nombre', 'Nom', 'Name', 'Nome', '이름', 'Tên'],
    ['宽度', '寬度', 'Width', 'Ширина', 'Ancho', 'Largeur', 'Breite', 'Largura', '너비', 'Chiều rộng'],
    ['高度', '高度', 'Height', 'Высота', 'Alto', 'Hauteur', 'Höhe', 'Altura', '높이', 'Chiều cao'],
    ['所有者', '所有者', 'Owner', 'Владелец', 'Propietario', 'Propriétaire', 'Besitzer', 'Dono', '소유자', 'Chủ sở hữu'],
    ['保护', '保護', 'Protected', 'Защищено', 'Protegido', 'Protégé', 'Geschützt', 'Protegido', '보호', 'Bảo vệ'],
    ['公开', '公開', 'Public', 'Публично', 'Público', 'Public', 'Öffentlich', 'Público', '공개', 'Công khai'],
    ['对象', '對象', 'Target', 'Объект', 'Objetivo', 'Cible', 'Ziel', 'Alvo', '대상', 'Đối tượng'],
    ['类型', '類型', 'Type', 'Тип', 'Tipo', 'Type', 'Typ', 'Tipo', '유형', 'Loại'],
    ['原因', '原因', 'Reason', 'Причина', 'Motivo', 'Raison', 'Grund', 'Motivo', '사유', 'Lý do'],
    ['到期时间', '到期時間', 'Expiry', 'Срок окончания', 'Vencimiento', 'Expiration', 'Ablauf', 'Expiração', '만료 시간', 'Hết hạn'],
    ['备注', '備註', 'Note', 'Заметка', 'Nota', 'Note', 'Notiz', 'Nota', '메모', 'Ghi chú'],
    ['名单类型', '名單類型', 'List type', 'Тип списка', 'Tipo de lista', 'Type de liste', 'Listentyp', 'Tipo de lista', '목록 유형', 'Loại danh sách'],
    ['允许', '允許', 'Allow', 'Разрешить', 'Permitir', 'Autoriser', 'Erlauben', 'Permitir', '허용', 'Cho phép'],
    ['拒绝', '拒絕', 'Deny', 'Запретить', 'Denegar', 'Refuser', 'Verweigern', 'Negar', '거부', 'Từ chối'],
    ['玩家', '玩家', 'Player', 'Игрок', 'Jugador', 'Joueur', 'Spieler', 'Jogador', '플레이어', 'Người chơi'],
    ['新建一条', '新建一條', 'Create new', 'Создать', 'Crear nuevo', 'Créer', 'Neu erstellen', 'Criar novo', '새로 만들기', 'Tạo mới'],
    ['保存这一条', '儲存這一條', 'Save this entry', 'Сохранить запись', 'Guardar esta entrada', 'Enregistrer cette entrée', 'Diesen Eintrag speichern', 'Salvar esta entrada', '이 항목 저장', 'Lưu mục này'],
    ['删除这一条', '刪除這一條', 'Delete this entry', 'Удалить запись', 'Eliminar esta entrada', 'Supprimer cette entrée', 'Diesen Eintrag löschen', 'Excluir esta entrada', '이 항목 삭제', 'Xóa mục này'],
    ['还没有记录，展开后在下面新建。', '還沒有記錄，展開後在下面新建。', 'No entries yet. Expand and create one below.', 'Записей пока нет. Разверните и создайте ниже.', 'Sin entradas. Expande y crea una abajo.', 'Aucune entrée. Dépliez et créez-en une ci-dessous.', 'Noch keine Einträge. Ausklappen und unten erstellen.', 'Sem entradas. Expanda e crie abaixo.', '아직 기록이 없습니다. 펼친 뒤 아래에서 만드세요.', 'Chưa có mục nào. Mở ra và tạo bên dưới.'],
    ['确认删除这一条？', '確認刪除這一條？', 'Delete this entry?', 'Удалить эту запись?', '¿Eliminar esta entrada?', 'Supprimer cette entrée ?', 'Diesen Eintrag löschen?', 'Excluir esta entrada?', '이 항목을 삭제할까요?', 'Xóa mục này?'],
    ['世界控制', '世界控制', 'World control', 'Управление миром', 'Control del mundo', 'Contrôle du monde', 'Weltsteuerung', 'Controle do mundo', '세계 제어', 'Điều khiển thế giới'],
    ['时间控制', '時間控制', 'Time control', 'Управление временем', 'Control del tiempo', 'Contrôle du temps', 'Zeitsteuerung', 'Controle do tempo', '시간 제어', 'Điều khiển thời gian'],
    ['黎明 04:30', '黎明 04:30', 'Dawn 04:30', 'Рассвет 04:30', 'Amanecer 04:30', 'Aube 04:30', 'Morgengrauen 04:30', 'Amanhecer 04:30', '새벽 04:30', 'Bình minh 04:30'],
    ['正午 12:00', '正午 12:00', 'Noon 12:00', 'Полдень 12:00', 'Mediodía 12:00', 'Midi 12:00', 'Mittag 12:00', 'Meio-dia 12:00', '정오 12:00', 'Trưa 12:00'],
    ['黄昏 18:00', '黃昏 18:00', 'Dusk 18:00', 'Сумерки 18:00', 'Atardecer 18:00', 'Crépuscule 18:00', 'Abenddämmerung 18:00', 'Entardecer 18:00', '황혼 18:00', 'Hoàng hôn 18:00'],
    ['午夜 00:00', '午夜 00:00', 'Midnight 00:00', 'Полночь 00:00', 'Medianoche 00:00', 'Minuit 00:00', 'Mitternacht 00:00', 'Meia-noite 00:00', '자정 00:00', 'Nửa đêm 00:00'],
    ['自定义时间，例如 13:45', '自訂時間，例如 13:45', 'Custom time, e.g. 13:45', 'Своё время, напр. 13:45', 'Hora personalizada, ej. 13:45', 'Heure personnalisée, ex. 13:45', 'Eigene Zeit, z. B. 13:45', 'Hora personalizada, ex. 13:45', '사용자 시간, 예: 13:45', 'Giờ tùy chỉnh, vd 13:45'],
    ['设置时间', '設定時間', 'Set time', 'Установить время', 'Establecer hora', 'Définir l’heure', 'Zeit setzen', 'Definir hora', '시간 설정', 'Đặt giờ'],
    ['天气与事件', '天氣與事件', 'Weather & events', 'Погода и события', 'Clima y eventos', 'Météo et événements', 'Wetter & Ereignisse', 'Clima e eventos', '날씨와 이벤트', 'Thời tiết & sự kiện'],
    ['血月', '血月', 'Blood moon', 'Кровавая луна', 'Luna de sangre', 'Lune de sang', 'Blutmond', 'Lua de sangue', '블러드문', 'Trăng máu'],
    ['日食', '日食', 'Eclipse', 'Затмение', 'Eclipse', 'Éclipse', 'Sonnenfinsternis', 'Eclipse', '일식', 'Nhật thực'],
    ['下雨', '下雨', 'Rain', 'Дождь', 'Lluvia', 'Pluie', 'Regen', 'Chuva', '비', 'Mưa'],
    ['史莱姆雨', '史萊姆雨', 'Slime rain', 'Дождь из слизней', 'Lluvia de slimes', 'Pluie de slimes', 'Schleimregen', 'Chuva de slimes', '슬라임 비', 'Mưa slime'],
    ['沙尘暴', '沙塵暴', 'Sandstorm', 'Песчаная буря', 'Tormenta de arena', 'Tempête de sable', 'Sandsturm', 'Tempestade de areia', '모래폭풍', 'Bão cát'],
    ['灯笼夜', '燈籠夜', 'Lantern night', 'Ночь фонарей', 'Noche de linternas', 'Nuit des lanternes', 'Laternenacht', 'Noite das lanternas', '랜턴 밤', 'Đêm đèn lồng'],
    ['派对', '派對', 'Party', 'Вечеринка', 'Fiesta', 'Fête', 'Party', 'Festa', '파티', 'Tiệc'],
    ['开启', '開啟', 'On', 'Вкл', 'Activar', 'Activer', 'An', 'Ligar', '켜기', 'Bật'],
    ['关闭', '關閉', 'Off', 'Выкл', 'Desactivar', 'Désactiver', 'Aus', 'Desligar', '끄기', 'Tắt'],
    ['入侵事件', '入侵事件', 'Invasion', 'Вторжение', 'Invasión', 'Invasion', 'Invasion', 'Invasão', '침공 이벤트', 'Sự kiện xâm lược'],
    ['发起入侵', '發起入侵', 'Start invasion', 'Начать вторжение', 'Iniciar invasión', 'Lancer l’invasion', 'Invasion starten', 'Iniciar invasão', '침공 시작', 'Bắt đầu xâm lược'],
    ['召唤 Boss', '召喚 Boss', 'Spawn boss', 'Призвать босса', 'Invocar jefe', 'Invoquer un boss', 'Boss beschwören', 'Invocar chefe', '보스 소환', 'Triệu hồi boss'],
    ['召唤', '召喚', 'Spawn', 'Призвать', 'Invocar', 'Invoquer', 'Beschwören', 'Invocar', '소환', 'Triệu hồi'],
    ['砸陨石', '砸隕石', 'Drop meteor', 'Сбросить метеорит', 'Lanzar meteorito', 'Faire tomber un météore', 'Meteor fallen lassen', 'Lançar meteoro', '운석 떨어뜨리기', 'Thả thiên thạch'],
    ['清理 NPC', '清理 NPC', 'Butcher NPCs', 'Убрать NPC', 'Eliminar NPC', 'Éliminer les NPC', 'NPCs entfernen', 'Eliminar NPCs', 'NPC 정리', 'Dọn NPC'],
    ['液体沉降', '液體沉降', 'Settle liquids', 'Осадить жидкости', 'Asentar líquidos', 'Stabiliser les liquides', 'Flüssigkeiten setzen', 'Assentar líquidos', '액체 안정화', 'Lắng chất lỏng'],
    ['立即保存世界', '立即儲存世界', 'Save world now', 'Сохранить мир сейчас', 'Guardar mundo ahora', 'Enregistrer le monde', 'Welt jetzt speichern', 'Salvar mundo agora', '세계 즉시 저장', 'Lưu thế giới ngay'],
    ['自动保存', '自動儲存', 'Autosave', 'Автосохранение', 'Guardado automático', 'Sauvegarde auto', 'Autom. Speichern', 'Salvamento automático', '자동 저장', 'Tự động lưu'],
    ['世界难度', '世界難度', 'World difficulty', 'Сложность мира', 'Dificultad del mundo', 'Difficulté du monde', 'Weltschwierigkeit', 'Dificuldade do mundo', '세계 난이도', 'Độ khó thế giới'],
    ['普通', '普通', 'Normal', 'Обычная', 'Normal', 'Normal', 'Normal', 'Normal', '보통', 'Thường'],
    ['专家', '專家', 'Expert', 'Эксперт', 'Experto', 'Expert', 'Experte', 'Especialista', '전문가', 'Chuyên gia'],
    ['大师', '大師', 'Master', 'Мастер', 'Maestro', 'Maître', 'Meister', 'Mestre', '마스터', 'Bậc thầy'],
    ['旅途', '旅途', 'Journey', 'Путешествие', 'Viaje', 'Voyage', 'Reise', 'Jornada', '여행', 'Hành trình'],
    ['应用难度', '套用難度', 'Apply difficulty', 'Применить сложность', 'Aplicar dificultad', 'Appliquer la difficulté', 'Schwierigkeit anwenden', 'Aplicar dificuldade', '난이도 적용', 'Áp độ khó'],
    ['随时可改，立即生效并自动存档。只改当前世界；在本页顶部勾选几台，就同时改那几个世界。旅途模式需要旅途角色才能进。', '隨時可改，立即生效並自動存檔。只改目前世界；在本頁頂部勾選幾台，就同時改那幾個世界。旅途模式需要旅途角色才能進。', 'Change anytime — applies at once and auto-saves. Only the current world unless you tick machines at the top of this page. Journey mode needs a Journey character.', 'Можно менять в любой момент — применяется сразу и сохраняется. Только текущий мир, если не отметить машины вверху страницы. Для путешествия нужен персонаж путешествия.', 'Cambia cuando quieras: se aplica al instante y se guarda. Solo el mundo actual salvo que marques máquinas arriba. El modo Viaje necesita un personaje de Viaje.', 'Modifiable à tout moment — effet immédiat et sauvegarde auto. Monde actuel seulement, sauf machines cochées en haut. Le mode Voyage exige un personnage Voyage.', 'Jederzeit änderbar — wirkt sofort und speichert automatisch. Nur die aktuelle Welt, außer oben ausgewählte Maschinen. Reise-Modus braucht einen Reise-Charakter.', 'Altere a qualquer momento — aplica na hora e salva. Só o mundo atual, salvo máquinas marcadas no topo. Jornada exige personagem de Jornada.', '언제든 바꿀 수 있고 즉시 적용·자동 저장됩니다. 위에서 머신을 체크하지 않으면 현재 세계만 바뀝니다. 여행 모드는 여행 캐릭터가 필요합니다.', 'Đổi bất cứ lúc nào — áp dụng ngay và tự lưu. Chỉ thế giới hiện tại trừ khi tick máy ở đầu trang. Chế độ Hành trình cần nhân vật Hành trình.'],
    ['把世界难度改成', '把世界難度改成', 'Change world difficulty to', 'Изменить сложность мира на', 'Cambiar la dificultad del mundo a', 'Changer la difficulté du monde en', 'Weltschwierigkeit ändern auf', 'Mudar a dificuldade do mundo para', '세계 난이도를 다음으로 변경', 'Đổi độ khó thế giới thành'],
    ['风速', '風速', 'Wind speed', 'Скорость ветра', 'Velocidad del viento', 'Vitesse du vent', 'Windgeschwindigkeit', 'Velocidade do vento', '풍속', 'Tốc độ gió'],
    ['设置风速', '設定風速', 'Set wind', 'Установить ветер', 'Establecer viento', 'Définir le vent', 'Wind setzen', 'Definir vento', '풍속 설정', 'Đặt gió'],
    ['这些会真的改变世界进程，先跟玩家打个招呼。', '這些會真的改變世界進程，先跟玩家打個招呼。', 'These really change world progression — warn players first.', 'Это реально меняет прогресс мира — предупредите игроков.', 'Esto cambia el progreso del mundo: avisa a los jugadores.', 'Cela change vraiment la progression du monde — prévenez les joueurs.', 'Das verändert den Weltfortschritt wirklich — Spieler vorher warnen.', 'Isso muda o progresso do mundo — avise os jogadores.', '세계 진행이 실제로 바뀝니다. 먼저 플레이어에게 알리세요.', 'Việc này thay đổi tiến trình thế giới — báo người chơi trước.'],
    ['保存', '儲存', 'Save', 'Сохранить', 'Guardar', 'Enregistrer', 'Speichern', 'Salvar', '저장', 'Lưu'],
    ['删除', '刪除', 'Delete', 'Удалить', 'Eliminar', 'Supprimer', 'Löschen', 'Excluir', '삭제', 'Xóa'],
    ['刷新', '重新整理', 'Refresh', 'Обновить', 'Actualizar', 'Actualiser', 'Aktualisieren', 'Atualizar', '새로고침', 'Làm mới'],
    ['加载中…', '載入中…', 'Loading…', 'Загрузка…', 'Cargando…', 'Chargement…', 'Laden…', 'Carregando…', '불러오는 중…', 'Đang tải…'],
    ['读取失败', '讀取失敗', 'Failed to load', 'Не удалось загрузить', 'Error al cargar', 'Échec du chargement', 'Laden fehlgeschlagen', 'Falha ao carregar', '읽기 실패', 'Đọc thất bại'],
    ['已保存', '已儲存', 'Saved', 'Сохранено', 'Guardado', 'Enregistré', 'Gespeichert', 'Salvo', '저장됨', 'Đã lưu'],
    ['保存失败', '儲存失敗', 'Save failed', 'Не удалось сохранить', 'Error al guardar', 'Échec de l’enregistrement', 'Speichern fehlgeschlagen', 'Falha ao salvar', '저장 실패', 'Lưu thất bại'],
    ['已执行', '已執行', 'Done', 'Выполнено', 'Hecho', 'Fait', 'Erledigt', 'Feito', '실행됨', 'Đã thực hiện'],
    ['执行失败', '執行失敗', 'Failed', 'Не удалось', 'Falló', 'Échec', 'Fehlgeschlagen', 'Falhou', '실행 실패', 'Thực hiện thất bại'],
    ['未知错误', '未知錯誤', 'Unknown error', 'Неизвестная ошибка', 'Error desconocido', 'Erreur inconnue', 'Unbekannter Fehler', 'Erro desconhecido', '알 수 없는 오류', 'Lỗi không rõ'],
    ['填个有效数字', '填個有效數字', 'Enter a valid number', 'Введите число', 'Escribe un número válido', 'Entrez un nombre valide', 'Gültige Zahl eingeben', 'Digite um número válido', '유효한 숫자를 입력하세요', 'Nhập số hợp lệ'],
    ['格式不对', '格式不對', 'Bad format', 'Неверный формат', 'Formato incorrecto', 'Format incorrect', 'Falsches Format', 'Formato inválido', '형식이 잘못됨', 'Sai định dạng'],
    ['像 13:45 这样填', '像 13:45 這樣填', 'Use a time like 13:45', 'Укажите время, напр. 13:45', 'Usa una hora como 13:45', 'Utilisez une heure comme 13:45', 'Zeit wie 13:45 eingeben', 'Use um horário como 13:45', '13:45처럼 입력하세요', 'Nhập giờ như 13:45'],
    ['展开 / 收起', '展開 / 收起', 'Expand / collapse', 'Развернуть / свернуть', 'Expandir / contraer', 'Déplier / replier', 'Ausklappen / einklappen', 'Expandir / recolher', '펼치기 / 접기', 'Mở / thu gọn'],
    ["同步目标", "同步目標", "Sync targets", "Цели синхронизации", "Destinos de sincronización", "Cibles de synchronisation", "Sync-Ziele", "Destinos de sincronização", "동기화 대상", "Đích đồng bộ"],
    ["保存时同步到下面勾选的机器；不勾就只改当前实例", "儲存時同步到下面勾選的機器；不勾就只改目前實例", "Saves sync to the machines checked below; none checked = current instance only", "Сохранения синхронизируются на отмеченные машины; без отметок — только текущий инстанс", "Al guardar se sincroniza a las máquinas marcadas; sin marcar, solo la instancia actual", "L’enregistrement se synchronise sur les machines cochées ; aucune = instance actuelle seulement", "Speichern synchronisiert auf die markierten Maschinen; keine = nur aktuelle Instanz", "Salvar sincroniza às máquinas marcadas; nenhuma = só a instância atual", "저장 시 아래 체크한 머신에 동기화; 없으면 현재 인스턴스만", "Lưu sẽ đồng bộ tới máy đã chọn; không chọn = chỉ instance hiện tại"],
    ["角色数值与字段", "角色數值與欄位", "Character stats & fields", "Характеристики и поля", "Estadísticas y campos", "Statistiques et champs", "Charakterwerte & Felder", "Atributos e campos", "캐릭터 수치와 필드", "Chỉ số & trường nhân vật"],
    ["封禁去「封禁」页", "封禁去「封禁」頁", "Bans: go to Bans page", "Баны: страница «Баны»", "Baneos: página de baneos", "Bannissements : page dédiée", "Bans: zur Ban-Seite", "Banimentos: página de banimentos", "차단은 차단 페이지에서", "Cấm: sang trang Cấm"],
    ["背包去「背包」页", "背包去「背包」頁", "Inventory: go to Inventory page", "Инвентарь: страница инвентаря", "Inventario: página de inventario", "Inventaire : page dédiée", "Inventar: zur Inventarseite", "Inventário: página de inventário", "인벤토리는 인벤토리 페이지에서", "Túi đồ: sang trang Túi đồ"],
    ["在线操作去「在线玩家」页", "線上操作去「線上玩家」頁", "Online actions: go to Online players", "Действия онлайн: страница игроков", "Acciones en línea: jugadores en línea", "Actions en ligne : joueurs en ligne", "Online-Aktionen: zur Spielerseite", "Ações online: jogadores online", "온라인 조작은 온라인 플레이어 페이지에서", "Thao tác online: sang trang Người chơi online"],
    ["随时可改，立即生效并自动存档。只改当前实例；同步目标里勾了几台，就同时改那几台。旅途模式需要旅途角色才能进。", "隨時可改，立即生效並自動存檔。只改目前實例；同步目標裡勾了幾台，就同時改那幾台。旅途模式需要旅途角色才能進。", "Change anytime; applies and auto-saves at once. Current instance only, plus any sync targets checked. Journey needs a Journey character.", "Меняется в любой момент, применяется и сохраняется сразу. Только текущий инстанс и отмеченные цели. Journey требует персонажа Journey.", "Cámbialo cuando quieras; se aplica y guarda al instante. Solo la instancia actual y los destinos marcados. Viaje requiere personaje de viaje.", "Modifiable à tout moment ; effet et sauvegarde immédiats. Instance actuelle et cibles cochées. Voyage exige un personnage Voyage.", "Jederzeit änderbar, wirkt und speichert sofort. Nur aktuelle Instanz plus markierte Sync-Ziele. Reise braucht Reise-Charakter.", "Mude quando quiser; aplica e salva na hora. Só a instância atual e destinos marcados. Jornada exige personagem Jornada.", "언제든 변경 가능, 즉시 적용·자동 저장. 현재 인스턴스와 체크한 동기화 대상만. 여정은 여정 캐릭터 필요.", "Đổi bất cứ lúc nào; áp dụng và tự lưu ngay. Chỉ instance hiện tại và đích đã chọn. Hành trình cần nhân vật Hành trình."],
    ["随时可改，立即生效并自动存档。", "隨時可改，立即生效並自動存檔。", "Change anytime; applies and auto-saves at once.", "Меняется в любой момент, применяется и сохраняется сразу.", "Cámbialo cuando quieras; se aplica y guarda al instante.", "Modifiable à tout moment ; effet et sauvegarde immédiats.", "Jederzeit änderbar, wirkt und speichert sofort.", "Mude quando quiser; aplica e salva na hora.", "언제든 변경 가능, 즉시 적용·자동 저장.", "Đổi bất cứ lúc nào; áp dụng và tự lưu ngay."]
  ];
  var CA_DICT = {};
  CA_LANGS.forEach(function (lang, i) {
    CA_DICT[lang] = {};
    CA_I18N_ROWS.forEach(function (row) { CA_DICT[lang][row[0]] = row[i + 1]; });
  });
  function registerI18n() {
    var D = (root.PlazaI18N_DICT = root.PlazaI18N_DICT || {});
    CA_LANGS.forEach(function (lang) {
      D[lang] = Object.assign({}, CA_DICT[lang], D[lang] || {});
      /* 已有词条优先（不覆盖面板既有译法），新 key 由本文件补齐 */
      Object.keys(CA_DICT[lang]).forEach(function (k) { if (!(k in D[lang])) D[lang][k] = CA_DICT[lang][k]; });
    });
  }
  registerI18n();
  /* i18n.js 懒加载语言包时早期文件是整表赋值（D['en']={...}），
     可能把刚注册的新 key 冲掉；语言切换与稍后各补注册一次。tt() 另有内嵌兜底。 */
  if (typeof document !== 'undefined') {
    document.addEventListener('plaza:lang', function () {
      registerI18n();
      /* tt() 直接渲染译文，i18n 的 restore() 还原不了，切语言整页按新语言重绘 */
      if (state.root && state.root.isConnected) render(state.root, { keepData: true });
    });
    [1200, 3500].forEach(function (ms) { setTimeout(registerI18n, ms); });
  }
  function lang() {
    try { return (root.PlazaI18N && root.PlazaI18N.lang) || localStorage.getItem('plazaLang') || 'zh-CN'; }
    catch (e) { return 'zh-CN'; }
  }
  /* tt(简中原文, {n:.., s:..})：内嵌词典优先，其次面板 PlazaI18N.t，最后原文 */
  function tt(key, vars) {
    var out = key;
    var l = lang();
    if (l !== 'zh-CN') {
      /* 面板已有词条优先（译法一致），没有再用本文件内嵌词典兜底 */
      var fromPanel = root.PlazaI18N && root.PlazaI18N.t ? root.PlazaI18N.t(key) : key;
      out = fromPanel !== key ? fromPanel : ((CA_DICT[l] && CA_DICT[l][key]) || key);
    }
    if (vars) Object.keys(vars).forEach(function (k) { out = out.split('{' + k + '}').join(String(vars[k])); });
    return out;
  }

  /* ---------------- 基础 helper（优先复用 app.js 全局） ---------------- */
  function esc(v) {
    if (typeof root.esc === 'function' && root.esc !== esc) return root.esc(v);
    return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function api(path, opts) {
    opts = opts || {};
    if (typeof root.api === 'function') return root.api(path, opts);
    var init = { method: opts.method || 'GET', headers: {} };
    if (opts.body) { init.method = 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    return fetch(path, init).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }); })
      .catch(function (e) { return { ok: false, error: tt('读取失败') + (e && e.message ? '：' + e.message : '') }; });
  }
  function toast(title, msg, type) {
    if (typeof root.toast === 'function') return root.toast(title, msg, type);
    if (typeof console !== 'undefined') console.log('[charadmin]', title, msg || '');
  }
  function confirmBox(title, body, okText) {
    if (typeof root.confirmDialog === 'function') return root.confirmDialog({ title: title, body: body, okText: okText || tt('删除') });
    return Promise.resolve(typeof confirm === 'function' ? confirm(title) : true);
  }
  function itemName(name) {
    if (name && typeof root.itemDisplayName === 'function') { try { return root.itemDisplayName(name); } catch (e) { /* 忽略 */ } }
    return name || '';
  }
  function num(v, dflt) { var n = Number(v); return isFinite(n) ? n : (dflt || 0); }
  function pct(cur, max) { return max ? Math.max(0, Math.min(100, (num(cur) / num(max)) * 100)) : 0; }
  function bar(cur, max, cls) {
    return '<div class="hpbar ' + (cls || '') + '" data-u="u113"><i data-dyn-style="width:' + pct(cur, max) + '%"></i></div>';
  }

  var state = {
    root: null, characters: [], machines: [], world: null, buffs: [], warps: [],
    query: '', onlineOnly: false, syncAll: false, machineSel: {},
    economy: null, economyQuery: '', manage: {}, managePage: {}, loaded: {}, remote: false, remoteNote: '',
    openItems: {}, selectedSlot: null, busy: false
  };
  var COLLAPSE_KEY = 'plaza.charadmin.collapsed';
  function collapseMap() {
    try { var m = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; }
    catch (e) { return {}; }
  }
  /* 整卡默认收起；例外：世界控制（主功能）和角色主卡（带搜索）默认展开。
     用户手动切换后显式记 0/1，下次按用户选择。 */
  var CARD_DEFAULT_OPEN = { world: 1, characters: 1 };
  function cardCollapsed(id) {
    var m = collapseMap();
    if (id in m) return !!m[id];
    return !CARD_DEFAULT_OPEN[id];
  }
  function setCardCollapsed(id, collapsed) {
    var m = collapseMap();
    m[id] = collapsed ? 1 : 0;
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(m)); } catch (e) { /* 隐私模式 */ }
  }
  function syncPayload() {
    var ids = state.machines.filter(function (m) { return state.syncAll || state.machineSel[m.id]; }).map(function (m) { return m.id; });
    return { syncAllMachines: !!state.syncAll, syncAll: !!state.syncAll, machineIds: ids };
  }
  function withSync(body) { return Object.assign({}, body, syncPayload()); }

  /* ----------------  scoped 样式（只注入一次，不改 style.css） ---------------- */
  var CSS = [
    '.ca-wrap{display:grid;gap:16px}',
    '.ca-card{margin:0}',
    '.ca-card>h3.ca-toggle{cursor:pointer;user-select:none}',
    '.ca-card>h3.ca-toggle .ca-chev{margin-left:auto;color:var(--muted);transition:transform .15s}',
    '.ca-card.is-collapsed>h3.ca-toggle .ca-chev{transform:rotate(-90deg)}',
    '.card.ca-card.is-collapsed>.ca-keep{display:block !important;margin-bottom:10px}',
    '.ca-item{border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:10px}',
    '.ca-item>summary{cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
    '.ca-item>summary::-webkit-details-marker{display:none}',
    '.ca-item>summary::after{content:"▾";margin-left:auto;color:var(--muted)}',
    '.ca-item:not([open])>summary::after{transform:rotate(-90deg)}',
    '.ca-body{margin-top:12px;display:grid;gap:14px}',
    '.ca-sec{border-top:1px dashed var(--line);padding-top:12px}',
    '.ca-sec:first-child{border-top:0;padding-top:0}',
    '.ca-sec>b{display:block;margin-bottom:8px}',
    '.ca-bar-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}',
    '.ca-bar-row .ca-bar-lab{min-width:44px}',
    '.ca-check{display:inline-flex;align-items:center;gap:6px;cursor:pointer}',
    '.ca-slot{cursor:pointer;text-align:left;font:inherit;color:inherit;width:100%}',
    '.ca-slot.ca-sel{outline:2px solid var(--accent);outline-offset:-2px}',
    '.ca-table-wrap{overflow-x:auto}',
    '.ca-sync{display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center}',
    '@media(max-width:760px){.ca-item{padding:10px}.ca-bar-row .hpbar{flex-basis:100%}}'
  ].join('\n');
  function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('ca-style')) return;
    var st = document.createElement('style');
    st.id = 'ca-style'; st.textContent = CSS;
    document.head.appendChild(st);
  }

  /* ---------------- 数据归一（认别名、认 data 包一层） ---------------- */
  function unwrap(r) { return (r && r.data && typeof r.data === 'object') ? Object.assign({}, r, r.data) : (r || {}); }
  function asList(v) { return Array.isArray(v) ? v : []; }
  var SECTIONS = [
    { key: 'inventory', label: '背包格子', slots: 50 },
    { key: 'armor', label: '装备栏', slots: 20 },
    { key: 'dyes', label: '染料栏', slots: 10 },
    { key: 'misc', label: '杂物栏', slots: 10 },
    { key: 'piggy', label: '存钱罐', slots: 40 },
    { key: 'safe', label: '保险箱', slots: 40 },
    { key: 'void', label: '虚空袋', slots: 40 }
  ];
  function normSlot(it, idx) {
    if (!it || typeof it !== 'object') return null;
    var netID = it.netID != null ? it.netID : (it.netId != null ? it.netId : (it.id != null ? it.id : it.type));
    return {
      slot: it.slot != null ? num(it.slot) : idx,
      netID: netID == null ? '' : netID,
      name: it.name || it.Name || '',
      stack: it.stack != null ? num(it.stack, 1) : (it.amount != null ? num(it.amount, 1) : 1),
      prefix: it.prefix != null ? num(it.prefix) : (it.Prefix != null ? num(it.Prefix) : 0)
    };
  }
  function normCharacter(c, idx) {
    c = c || {};
    var pos = c.position;
    if (pos && typeof pos === 'object') pos = (pos.x != null ? pos.x : '?') + ', ' + (pos.y != null ? pos.y : '?');
    var out = {
      id: c.id != null ? String(c.id) : (c.name || c.account || String(idx)),
      name: c.name || c.nickname || c.account || String(idx),
      account: c.account || c.username || '',
      group: c.group || '',
      online: !!c.online,
      ip: c.ip || '', uuid: c.uuid || '', home: c.home || '',
      tempGroup: c.tempGroup || c.tempgroup || '',
      position: pos || '',
      hp: num(c.hp != null ? c.hp : c.health), maxHp: num(c.maxHp != null ? c.maxHp : (c.maxhp != null ? c.maxhp : c.maxHealth)),
      mp: num(c.mp != null ? c.mp : c.mana), maxMp: num(c.maxMp != null ? c.maxMp : (c.maxmp != null ? c.maxmp : c.maxMana)),
      balance: c.balance,
      fields: (c.fields && typeof c.fields === 'object') ? c.fields : {},
      raw: c
    };
    SECTIONS.forEach(function (s) {
      var list = asList(c[s.key]).map(normSlot).filter(Boolean);
      out[s.key] = list;
      out['has_' + s.key] = Array.isArray(c[s.key]);
    });
    return out;
  }
  function normCharacters(r) {
    var d = unwrap(r);
    return {
      characters: asList(d.characters || d.players || d.items).map(normCharacter),
      machines: asList(d.machines).map(function (m) {
        return typeof m === 'string' ? { id: m, name: m } : { id: String(m.id != null ? m.id : (m.name || '')), name: m.name || String(m.id || ''), online: m.online };
      }).filter(function (m) { return m.id; }),
      world: d.world || null,
      buffs: asList(d.buffs),
      warps: asList(d.warps),
      remote: !!d.remote, note: d.note || ''
    };
  }

  /* ---------------- 卡片骨架 ---------------- */
  var MANAGE_KINDS = [
    { kind: 'regions', label: '区域', fields: [
      { k: 'name', label: '名称' }, { k: 'x', label: '坐标 X', type: 'number' }, { k: 'y', label: '坐标 Y', type: 'number' },
      { k: 'width', label: '宽度', type: 'number' }, { k: 'height', label: '高度', type: 'number' },
      { k: 'owner', label: '所有者' }, { k: 'group', label: '用户组' }, { k: 'protected', label: '保护', type: 'checkbox' } ] },
    { kind: 'houses', label: '房屋', fields: [
      { k: 'name', label: '名称' }, { k: 'owner', label: '所有者' },
      { k: 'x', label: '坐标 X', type: 'number' }, { k: 'y', label: '坐标 Y', type: 'number' },
      { k: 'width', label: '宽度', type: 'number' }, { k: 'height', label: '高度', type: 'number' } ] },
    { kind: 'warps', label: '传送点', fields: [
      { k: 'name', label: '名称' }, { k: 'x', label: '坐标 X', type: 'number' }, { k: 'y', label: '坐标 Y', type: 'number' },
      { k: 'public', label: '公开', type: 'checkbox' } ] },
    { kind: 'homes', label: '家的位置', fields: [
      { k: 'owner', label: '所有者' }, { k: 'name', label: '名称' },
      { k: 'x', label: '坐标 X', type: 'number' }, { k: 'y', label: '坐标 Y', type: 'number' } ] },
    { kind: 'ips', label: 'IP 名单', fields: [
      { k: 'ip', label: 'IP' },
      { k: 'mode', label: '名单类型', type: 'select', options: ['allow', 'deny'], optionLabels: { allow: '允许', deny: '拒绝' } },
      { k: 'note', label: '备注' } ] },
    { kind: 'uuids', label: 'UUID 名单', fields: [
      { k: 'uuid', label: 'UUID' }, { k: 'owner', label: '所有者' },
      { k: 'mode', label: '名单类型', type: 'select', options: ['allow', 'deny'], optionLabels: { allow: '允许', deny: '拒绝' } },
      { k: 'note', label: '备注' } ] },
    { kind: 'tempgroups', label: '临时组管理', fields: [
      { k: 'player', label: '玩家' }, { k: 'group', label: '临时组' },
      { k: 'expires', label: '到期时间' }, { k: 'note', label: '备注' } ] }
  ];
  function card(id, title, sub, bodyHtml, keepHtml) {
    var col = cardCollapsed(id);
    return '<div class="card ca-card' + (col ? ' is-collapsed' : '') + '" data-ca-card="' + esc(id) + '" data-c-col-ready="1">' +
      '<h3 class="ca-toggle" data-ca-toggle="' + esc(id) + '" role="button" tabindex="0" aria-expanded="' + (col ? 'false' : 'true') + '" title="' + esc(tt('展开 / 收起')) + '">' +
      '<span class="dot"></span>' + esc(tt(title)) +
      (sub ? ' <span class="sub">' + esc(sub) + '</span>' : '') +
      '<span class="ca-chev" aria-hidden="true">▾</span></h3>' +
      (keepHtml ? '<div class="ca-keep">' + keepHtml + '</div>' : '') +
      '<div class="ca-card-body">' + bodyHtml + '</div></div>';
  }
  function field(label, inner) {
    return '<label class="field"><span>' + esc(tt(label)) + '</span>' + inner + '</label>';
  }
  function syncBarHtml() {
    var machines = state.machines.length ? state.machines : [{ id: 'local', name: tt('本机') }];
    return '<div class="card ca-card" data-c-col-ready="1"><div class="mini muted" data-u="u24"><b>' + esc(tt('同步目标')) + '</b> · ' + esc(tt('保存时同步到下面勾选的机器；不勾就只改当前实例')) + '</div><div class="ca-sync">' +
      '<label class="ca-check"><input type="checkbox" data-ca-sync-all ' + (state.syncAll ? 'checked' : '') + ' /> <b>' + esc(tt('同步全部机器')) + '</b></label>' +
      machines.map(function (m) {
        return '<label class="ca-check"><input type="checkbox" data-ca-machine="' + esc(m.id) + '" ' +
          ((state.syncAll || state.machineSel[m.id]) ? 'checked' : '') + (state.syncAll ? ' disabled' : '') + ' /> ' + esc(m.name) +
          (m.online === false ? ' <span class="tag red">' + esc(tt('离线')) + '</span>' : '') + '</label>';
      }).join('') +
      '<button class="btn small ghost" type="button" data-ca-refresh>' + esc(tt('刷新')) + '</button>' +
      '</div><div class="mini muted" data-u="u22">' + esc(tt('勾选后，本页每次保存都会同步到全部机器；也可以只勾下面几台。')) + '</div></div>';
  }
  function skeletonHtml() {
    var manageCards = MANAGE_KINDS.map(function (m) {
      return card('manage-' + m.kind, m.label, '', '<div data-ca-manage="' + esc(m.kind) + '"><div class="empty">' + esc(tt('加载中…')) + '</div></div>');
    }).join('');
    return '<div class="ca-wrap">' + syncBarHtml() +
      card('characters', '角色数值与字段', tt('共 {n} 个角色', { n: state.characters.length }),
        '<div data-ca-char-list><div class="empty">' + esc(tt('加载中…')) + '</div></div>',
        '<div class="search-row"><input data-ca-query placeholder="' + esc(tt('搜索角色 / 账号')) + '" value="' + esc(state.query) + '" autocomplete="off" />' +
        '<label class="ca-check"><input type="checkbox" data-ca-online-only ' + (state.onlineOnly ? 'checked' : '') + ' /> ' + esc(tt('只看在线')) + '</label></div>') +
      card('economy', '经济余额', '',
        '<div data-ca-economy-list><div class="empty">' + esc(tt('加载中…')) + '</div></div>',
        '<div class="search-row"><input data-ca-economy-query placeholder="' + esc(tt('搜索账户')) + '" value="' + esc(state.economyQuery) + '" autocomplete="off" /></div>') +
      manageCards +
      '<div class="card ca-card" data-c-col-ready="1"><div class="btn-row">' +
      '<a class="btn small ghost" href="#/bans">' + esc(tt('封禁去「封禁」页')) + '</a>' +
      '<a class="btn small ghost" href="#/inventory">' + esc(tt('背包去「背包」页')) + '</a>' +
      '<a class="btn small ghost" href="#/players">' + esc(tt('在线操作去「在线玩家」页')) + '</a>' +
      '</div></div>' +
      '</div>';
  }

  /* ---------------- 角色列表 ---------------- */
  var COMMON_BUFFS = [
    [2, 'Regeneration'], [3, 'Swiftness'], [5, 'Ironskin'], [6, 'Mana Regeneration'],
    [7, 'Magic Power'], [8, 'Featherfall'], [9, 'Spelunker'], [11, 'Shine'],
    [12, 'Night Owl'], [13, 'Battle'], [14, 'Thorns'], [15, 'Water Walking'],
    [16, 'Archery'], [17, 'Hunter'], [18, 'Gravitation'], [26, 'Well Fed'],
    [29, 'Clairvoyance'], [48, 'Honey'], [58, 'Rapid Healing'], [87, 'Lucky'],
    [93, 'Ammo Box'], [94, 'Ammo Reservation'], [104, 'Bewitched'], [105, 'War Table'],
    [106, 'Sharpened'], [150, 'Celestial Shell'], [207, 'Sugar Rush']
  ];
  function slotHtml(c, section, slotIdx) {
    var it = null;
    (c[section.key] || []).forEach(function (x) { if (x.slot === slotIdx) it = x; });
    var sel = state.selectedSlot && state.selectedSlot.charId === c.id &&
      state.selectedSlot.section === section.key && state.selectedSlot.slot === slotIdx;
    var disp = it && it.name ? itemName(it.name) : (it && it.netID !== '' && num(it.netID) ? '#' + it.netID : '');
    var title = tt('第 {n} 格', { n: slotIdx + 1 }) + (disp ? ' · ' + disp + ' ×' + (it.stack || 1) : ' · ' + tt('空格'));
    return '<button type="button" class="slot ca-slot ' + (disp ? 'has' : 'empty') + (sel ? ' ca-sel' : '') + '"' +
      ' data-ca-slot data-char="' + esc(c.id) + '" data-section="' + esc(section.key) + '" data-slot="' + slotIdx + '"' +
      ' title="' + esc(title) + '">' +
      (disp ? '<div class="nm">' + esc(disp) + '</div>' +
        (it.name ? '<img class="ic" loading="lazy" alt="" src="/api/item-icon?name=' + encodeURIComponent(it.name) + '" data-remove-on-error="1">' : '') +
        '<div class="ct">×' + esc(it.stack || 1) + '</div>' + (it.prefix ? '<div class="pfx">+' + esc(it.prefix) + '</div>' : '')
        : '<div class="nm">' + esc(slotIdx + 1) + '</div>') +
      '</button>';
  }
  function slotEditorHtml(c) {
    var s = state.selectedSlot;
    var cur = null;
    if (s && s.charId === c.id) {
      (c[s.section] || []).forEach(function (x) { if (x.slot === s.slot) cur = x; });
    }
    var itemVal = cur ? (cur.name || (cur.netID !== '' ? String(cur.netID) : '')) : '';
    return '<div data-ca-slot-editor-wrap="' + esc(c.id) + '"><div class="grid g3" data-u="u32" data-ca-slot-editor="' + esc(c.id) + '">' +
      field('物品（英文名或数字 ID）', '<input data-ca-slot-item list="caItemList" value="' + esc(itemVal) + '" autocomplete="off" />') +
      field('数量', '<input data-ca-slot-stack type="number" min="0" max="9999" value="' + esc(cur ? cur.stack : 1) + '" />') +
      field('前缀 ID', '<input data-ca-slot-prefix type="number" min="0" max="255" value="' + esc(cur ? cur.prefix : 0) + '" />') +
      '</div><div class="btn-row">' +
      '<button class="btn small primary" type="button" data-ca-slot-save data-char="' + esc(c.id) + '">' + esc(tt('保存这一格')) + '</button>' +
      '<button class="btn small danger" type="button" data-ca-slot-clear data-char="' + esc(c.id) + '">' + esc(tt('清空这一格')) + '</button>' +
      '<span class="mini muted">' + esc(s && s.charId === c.id ? tt('第 {n} 格', { n: s.slot + 1 }) : tt('先点一个格子')) + '</span></div></div>';
  }
  function characterHtml(c) {
    var open = !!state.openItems['char:' + c.id];
    var onlineNames = state.characters.filter(function (x) { return x.online && x.id !== c.id; }).map(function (x) { return x.name; });
    var warpNames = state.warps.map(function (w) { return typeof w === 'string' ? w : (w && w.name); }).filter(Boolean);
    var buffOpts = (state.buffs.length ? state.buffs.map(function (b) { return [b.id, b.name || ('#' + b.id)]; }) : COMMON_BUFFS)
      .map(function (b) { return '<option value="' + esc(b[0]) + '">' + esc(b[1]) + ' (' + esc(b[0]) + ')</option>'; }).join('');
    var sections = SECTIONS.filter(function (s) { return s.key === 'inventory' || c['has_' + s.key]; }).map(function (s) {
      var count = Math.max(s.key === 'inventory' ? s.slots : 0,
        (c[s.key] || []).reduce(function (m, x) { return Math.max(m, x.slot + 1); }, 0));
      var cells = '';
      for (var i = 0; i < count; i++) cells += slotHtml(c, s, i);
      return '<div class="ca-sec"><b>' + esc(tt(s.label)) + '</b><div class="inv-grid">' + cells + '</div></div>';
    }).join('');
    var extraFields = Object.keys(c.fields).map(function (k) {
      var v = c.fields[k];
      var inner = typeof v === 'boolean'
        ? '<input type="checkbox" data-ca-field="' + esc(k) + '" ' + (v ? 'checked' : '') + ' />'
        : '<input data-ca-field="' + esc(k) + '" value="' + esc(v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : v)) + '" autocomplete="off" />';
      return field(k, inner);
    }).join('');
    return '<details class="ca-item" data-ca-item="char:' + esc(c.id) + '"' + (open ? ' open' : '') + '>' +
      '<summary><b>' + esc(c.name) + '</b>' +
      (c.account ? '<span class="mini muted">' + esc(c.account) + '</span>' : '') +
      (c.group ? '<span class="tag">' + esc(c.group) + '</span>' : '') +
      '<span class="tag ' + (c.online ? 'green' : '') + '">' + esc(tt(c.online ? '在线' : '离线')) + '</span>' +
      (c.balance != null ? '<span class="tag gold">' + esc(tt('余额')) + ' ' + esc(c.balance) + '</span>' : '') +
      '<span class="mini muted">' + esc(tt('生命')) + ' ' + esc(c.hp) + '/' + esc(c.maxHp || '?') +
      ' · ' + esc(tt('魔力')) + ' ' + esc(c.mp) + '/' + esc(c.maxMp || '?') + '</span></summary>' +
      '<div class="ca-body">' +
      /* 血条蓝条 + 数值修改 */
      '<div class="ca-sec">' +
      '<div class="ca-bar-row"><span class="ca-bar-lab">' + esc(tt('生命')) + '</span>' + bar(c.hp, c.maxHp, '') +
      '<span class="mini muted">' + esc(c.hp) + ' / ' + esc(c.maxHp || '?') + '</span></div>' +
      '<div class="ca-bar-row"><span class="ca-bar-lab">' + esc(tt('魔力')) + '</span>' + bar(c.mp, c.maxMp, 'mana') +
      '<span class="mini muted">' + esc(c.mp) + ' / ' + esc(c.maxMp || '?') + '</span></div>' +
      '<div class="grid g4" data-u="u32">' +
      field('当前生命', '<input data-ca-hp type="number" value="' + esc(c.hp) + '" />') +
      field('生命上限', '<input data-ca-maxhp type="number" min="0" value="' + esc(c.maxHp) + '" />') +
      field('当前魔力', '<input data-ca-mp type="number" value="' + esc(c.mp) + '" />') +
      field('魔力上限', '<input data-ca-maxmp type="number" min="0" value="' + esc(c.maxMp) + '" />') +
      '</div><button class="btn small primary" type="button" data-ca-save-values data-char="' + esc(c.id) + '">' + esc(tt('保存数值')) + '</button></div>' +
      '<div class="ca-sec"><div class="btn-row">' +
      '<a class="btn small ghost" href="#/players">' + esc(tt('在线操作去「在线玩家」页')) + '</a>' +
      '<a class="btn small ghost" href="#/inventory">' + esc(tt('背包去「背包」页')) + '</a>' +
      '<a class="btn small ghost" href="#/bans">' + esc(tt('封禁去「封禁」页')) + '</a>' +
      '</div></div>' +
      /* 字段 */
      '<div class="ca-sec"><b>' + esc(tt('角色字段')) + '</b><div class="grid g3" data-u="u32">' +
      field('角色名', '<input data-ca-f-name value="' + esc(c.name) + '" autocomplete="off" />') +
      field('账号', '<input data-ca-f-account value="' + esc(c.account) + '" autocomplete="off" />') +
      field('用户组', '<input data-ca-f-group value="' + esc(c.group) + '" autocomplete="off" />') +
      field('临时组', '<input data-ca-f-tempgroup value="' + esc(c.tempGroup) + '" autocomplete="off" />') +
      field('家', '<input data-ca-f-home value="' + esc(c.home) + '" autocomplete="off" />') +
      field('IP', '<input value="' + esc(c.ip) + '" readonly />') +
      field('UUID', '<input value="' + esc(c.uuid) + '" readonly />') +
      field('坐标', '<input value="' + esc(c.position) + '" readonly />') +
      extraFields +
      '</div><button class="btn small primary" type="button" data-ca-save-fields data-char="' + esc(c.id) + '">' + esc(tt('保存字段')) + '</button></div>' +
      '</div></details>';
  }
  function paintCharacters() {
    var box = state.root && state.root.querySelector('[data-ca-char-list]');
    if (!box) return;
    var q = state.query.trim().toLowerCase();
    var list = state.characters.filter(function (c) {
      if (state.onlineOnly && !c.online) return false;
      return !q || c.name.toLowerCase().indexOf(q) >= 0 || c.account.toLowerCase().indexOf(q) >= 0;
    });
    box.innerHTML = (list.length ? list.map(characterHtml).join('') : '<div class="empty">' + esc(tt('没有读到角色数据')) + '</div>') +
      '<datalist id="caItemList">' + (root.TSHOCK_ITEMS || []).map(function (i) {
        return '<option value="' + esc(i.en) + '">' + esc(itemName(i.en)) + '</option>';
      }).join('') + '</datalist>';
  }

  /* ---------------- 经济 ---------------- */
  function paintEconomy() {
    var box = state.root && state.root.querySelector('[data-ca-economy-list]');
    if (!box) return;
    var eco = state.economy || {};
    var accounts = asList(eco.accounts || eco.items);
    var q = state.economyQuery.trim().toLowerCase();
    var list = accounts.filter(function (a) {
      var n = String(a.name || a.account || '');
      return !q || n.toLowerCase().indexOf(q) >= 0;
    });
    if (!list.length) { box.innerHTML = '<div class="empty">' + esc(tt('没有读到经济账户')) + '</div>'; return; }
    box.innerHTML = list.map(function (a) {
      var id = a.id != null ? String(a.id) : (a.name || a.account || '');
      var name = a.name || a.account || id;
      var open = !!state.openItems['eco:' + id];
      return '<details class="ca-item" data-ca-item="eco:' + esc(id) + '"' + (open ? ' open' : '') + '>' +
        '<summary><b>' + esc(name) + '</b><span class="tag gold">' + esc(tt('余额')) + ' ' + esc(a.balance != null ? a.balance : 0) +
        (eco.currency ? ' ' + esc(eco.currency) : '') + '</span></summary>' +
        '<div class="ca-body"><div class="grid g3" data-u="u32">' +
        field('金额', '<input data-ca-eco-amount type="number" value="0" />') +
        field('转账给', '<input data-ca-eco-to autocomplete="off" />') +
        field('余额', '<input value="' + esc(a.balance != null ? a.balance : 0) + '" readonly />') +
        '</div><div class="btn-row">' +
        ['set', 'add', 'subtract', 'transfer'].map(function (act) {
          var lab = { set: '设为', add: '增加', subtract: '扣除', transfer: '转账' }[act];
          return '<button class="btn small' + (act === 'set' ? ' primary' : '') + '" type="button" data-ca-eco="' + act +
            '" data-id="' + esc(id) + '" data-name="' + esc(name) + '">' + esc(tt(lab)) + '</button>';
        }).join('') + '</div></div></details>';
    }).join('');
  }
  async function loadEconomy() {
    var r = await api('/api/charadmin/economy');
    if (!r || !r.ok) { toast(tt('读取失败'), (r && r.error) || tt('未知错误'), 'err'); state.economy = { accounts: [] }; }
    else state.economy = unwrap(r);
    state.loaded.economy = true;
    paintEconomy();
  }

  /* ---------------- 通用管理（区域/房屋/传送点/封禁/家/IP/UUID/临时组） ---------------- */
  function manageFieldHtml(f, val, prefix) {
    var attr = 'data-ca-mf="' + esc(f.k) + '"';
    if (f.type === 'checkbox') {
      return '<label class="ca-check" data-u="u114"><input type="checkbox" ' + attr + ' ' + (val ? 'checked' : '') + ' /> ' + esc(tt(f.label)) + '</label>';
    }
    if (f.type === 'select') {
      return field(f.label, '<select ' + attr + '>' + f.options.map(function (o) {
        var lab = f.optionLabels && f.optionLabels[o] ? tt(f.optionLabels[o]) : o;
        return '<option value="' + esc(o) + '"' + (String(val || '') === o ? ' selected' : '') + '>' + esc(lab) + '</option>';
      }).join('') + '</select>');
    }
    return field(f.label, '<input ' + attr + ' type="' + (f.type || 'text') + '" value="' + esc(val == null ? '' : val) + '" autocomplete="off" />');
  }
  function manageItemTitle(kind, item) {
    return item.name || item.identifier || item.ip || item.uuid ||
      ((item.owner || item.player || '') + (item.group ? ' → ' + item.group : '')) ||
      (item.id != null ? '#' + item.id : kind);
  }
  /* bans 分页条：只有封禁走分页（每页 50 条），其余分类一次拉完不显示 */
  function managePagerHtml(kind) {
    var p = state.managePage[kind];
    if (!p || !(p.totalPages > 1)) return '';
    var page = num(p.page, 1);
    return '<div class="btn-row" data-u="u115">' +
      '<button class="btn small" type="button" data-ca-manage-page="' + esc(kind) + '" data-page="' + (page - 1) + '"' +
      (page <= 1 ? ' disabled' : '') + '>' + esc(tt('上一页')) + '</button>' +
      '<span class="mini muted">' + page + ' / ' + num(p.totalPages, 1) + ' · ' + num(p.total) + '</span>' +
      '<button class="btn small" type="button" data-ca-manage-page="' + esc(kind) + '" data-page="' + (page + 1) + '"' +
      (page >= p.totalPages ? ' disabled' : '') + '>' + esc(tt('下一页')) + '</button></div>';
  }
  function paintManage(kind) {
    var box = state.root && state.root.querySelector('[data-ca-manage="' + kind + '"]');
    if (!box) return;
    var def = MANAGE_KINDS.filter(function (m) { return m.kind === kind; })[0];
    var items = asList(state.manage[kind]);
    var pager = managePagerHtml(kind);
    var createForm = '<div class="ca-sec"><b>' + esc(tt('新建一条')) + '</b>' +
      '<div class="grid g3" data-u="u32" data-ca-manage-create="' + esc(kind) + '">' +
      def.fields.map(function (f) { return manageFieldHtml(f, f.type === 'select' ? f.options[0] : ''); }).join('') +
      '</div><button class="btn small primary" type="button" data-ca-manage-create-btn="' + esc(kind) + '">' + esc(tt('新建一条')) + '</button></div>';
    box.innerHTML = pager + (items.length ? items.map(function (item) {
      var id = item.id != null ? String(item.id) : manageItemTitle(kind, item);
      var open = !!state.openItems['mg:' + kind + ':' + id];
      return '<details class="ca-item" data-ca-item="mg:' + esc(kind) + ':' + esc(id) + '"' + (open ? ' open' : '') + '>' +
        '<summary><b>' + esc(manageItemTitle(kind, item)) + '</b>' +
        (item.reason ? '<span class="mini muted">' + esc(item.reason) + '</span>' : '') +
        (item.expires ? '<span class="tag">' + esc(tt('到期时间')) + ' ' + esc(item.expires) + '</span>' : '') + '</summary>' +
        '<div class="ca-body"><div class="grid g3" data-u="u32" data-ca-manage-edit="' + esc(kind) + '" data-id="' + esc(id) + '">' +
        def.fields.map(function (f) { return manageFieldHtml(f, item[f.k]); }).join('') +
        '</div><div class="btn-row">' +
        '<button class="btn small primary" type="button" data-ca-manage-save="' + esc(kind) + '" data-id="' + esc(id) + '">' + esc(tt('保存这一条')) + '</button>' +
        '<button class="btn small danger" type="button" data-ca-manage-del="' + esc(kind) + '" data-id="' + esc(id) + '">' + esc(tt('删除这一条')) + '</button>' +
        '</div></div></details>';
    }).join('') : '<div class="empty">' + esc(tt('还没有记录，展开后在下面新建。')) + '</div>') + pager + createForm;
  }
  /* page 只对 bans 有意义：数字页码、'last' 跳末页（新建后看新条），
     不传则停留在当前页重拉（保存/删除后用）；后端页码超界自动落末页 */
  async function loadManage(kind, page) {
    var path = '/api/charadmin/manage/' + encodeURIComponent(kind);
    if (kind === 'bans') {
      var cur = state.managePage.bans;
      var target = page != null ? page : (cur && cur.page ? cur.page : 1);
      path += '?page=' + encodeURIComponent(target) + '&pageSize=50';
    }
    var r = await api(path);
    if (!r || !r.ok) { toast(tt('读取失败'), (r && r.error) || tt('未知错误'), 'err'); state.manage[kind] = []; }
    else {
      var d = unwrap(r);
      state.manage[kind] = asList(d.items || d[kind] || d.list);
      if (kind === 'bans' && d.totalPages != null) {
        state.managePage.bans = {
          page: num(d.page, 1), pageSize: num(d.pageSize, 50),
          total: num(d.total), totalPages: num(d.totalPages, 1)
        };
      }
    }
    state.loaded['manage:' + kind] = true;
    paintManage(kind);
  }
  function collectManage(container, def) {
    var item = {};
    def.fields.forEach(function (f) {
      var el = container.querySelector('[data-ca-mf="' + f.k + '"]');
      if (!el) return;
      if (f.type === 'checkbox') item[f.k] = !!el.checked;
      else if (f.type === 'number') item[f.k] = el.value === '' ? null : num(el.value);
      else item[f.k] = el.value.trim();
    });
    return item;
  }

  /* ---------------- 世界控制补全 ---------------- */
  function worldHtml() {
    var toggles = [
      ['bloodmoon', '血月'], ['eclipse', '日食'], ['rain', '下雨'], ['slimeRain', '史莱姆雨'],
      ['sandstorm', '沙尘暴'], ['lanternNight', '灯笼夜'], ['party', '派对'], ['autosave', '自动保存']
    ];
    var invasions = ['goblin', 'snowman', 'pirate', 'pumpkin', 'frost', 'martian', 'lunar'];
    var bosses = ['Eye of Cthulhu', 'Eater of Worlds', 'Brain of Cthulhu', 'Queen Bee', 'Skeletron',
      'Wall of Flesh', 'The Twins', 'The Destroyer', 'Skeletron Prime', 'Plantera', 'Golem',
      'Duke Fishron', 'Empress of Light', 'Queen Slime', 'Lunatic Cultist', 'Moon Lord', 'King Slime'];
    return '<div class="ca-sec"><b>' + esc(tt('时间控制')) + '</b><div class="btn-row">' +
      [['04:30', '黎明 04:30'], ['12:00', '正午 12:00'], ['18:00', '黄昏 18:00'], ['00:00', '午夜 00:00']].map(function (t) {
        return '<button class="btn small" type="button" data-ca-world-time="' + t[0] + '">' + esc(tt(t[1])) + '</button>';
      }).join('') + '</div>' +
      '<div class="search-row" data-u="u18"><input data-ca-world-custom-time placeholder="' + esc(tt('自定义时间，例如 13:45')) + '" autocomplete="off" />' +
      '<button class="btn" type="button" data-ca-world-custom-time-btn>' + esc(tt('设置时间')) + '</button></div></div>' +
      '<div class="ca-sec"><b>' + esc(tt('天气与事件')) + '</b>' +
      toggles.map(function (t) {
        return '<div data-u="u116"><span>' + esc(tt(t[1])) + '</span>' +
          '<span class="btn-row"><button class="btn small" type="button" data-ca-world-toggle="' + t[0] + '" data-enabled="1">' + esc(tt('开启')) + '</button>' +
          '<button class="btn small ghost" type="button" data-ca-world-toggle="' + t[0] + '" data-enabled="0">' + esc(tt('关闭')) + '</button></span></div>';
      }).join('') +
      '<div class="grid g3" data-u="u32">' +
      field('入侵事件', '<select data-ca-world-invasion>' + invasions.map(function (i) { return '<option>' + esc(i) + '</option>'; }).join('') + '</select>') +
      field('发起入侵', '<button class="btn block" type="button" data-ca-world-invasion-btn>' + esc(tt('发起入侵')) + '</button>') +
      field('召唤 Boss', '<select data-ca-world-boss>' + bosses.map(function (b) { return '<option>' + esc(b) + '</option>'; }).join('') + '</select>') +
      '</div><div class="btn-row">' +
      '<button class="btn small" type="button" data-ca-world-boss-btn>' + esc(tt('召唤')) + '</button>' +
      '<button class="btn small" type="button" data-ca-world-act="meteor">' + esc(tt('砸陨石')) + '</button>' +
      '<button class="btn small" type="button" data-ca-world-act="butcher">' + esc(tt('清理 NPC')) + '</button>' +
      '<button class="btn small" type="button" data-ca-world-act="settle">' + esc(tt('液体沉降')) + '</button>' +
      '<button class="btn small primary" type="button" data-ca-world-act="save">' + esc(tt('立即保存世界')) + '</button></div></div>' +
      '<div class="ca-sec"><b>' + esc(tt('世界难度')) + '</b>' +
      '<div class="note" data-u="u75">' +
      esc(tt('随时可改，立即生效并自动存档。只改当前实例；同步目标里勾了几台，就同时改那几台。旅途模式需要旅途角色才能进。')) +
      '</div>' +
      '<div class="grid g2" data-u="u89">' +
      field('世界难度', '<select data-ca-world-difficulty>' +
        [['normal', '普通'], ['expert', '专家'], ['master', '大师'], ['journey', '旅途']].map(function (d) {
          return '<option value="' + d[0] + '">' + esc(tt(d[1])) + '（' + d[0] + '）</option>';
        }).join('') + '</select>') +
      field('应用难度', '<button class="btn block primary" type="button" data-ca-world-difficulty-btn>' + esc(tt('应用难度')) + '</button>') +
      '</div></div>' +
      '<div class="ca-sec"><div class="grid g2" data-u="u32">' +
      field('风速', '<input data-ca-world-wind type="number" step="0.1" value="0" />') +
      field('设置风速', '<button class="btn block" type="button" data-ca-world-wind-btn>' + esc(tt('设置风速')) + '</button>') +
      '</div>' +
      '<div class="note warn" data-u="u16">' + esc(tt('这些会真的改变世界进程，先跟玩家打个招呼。')) + '</div></div>';
  }

  /* ---------------- 动作 ---------------- */
  function charById(id) { return state.characters.filter(function (c) { return c.id === String(id); })[0] || null; }
  async function post(path, body, okTitle) {
    if (state.busy) return null;
    state.busy = true;
    try {
      var r = await api(path, { body: withSync(body) });
      if (!r || !r.ok) { toast(tt('执行失败'), (r && r.error) || tt('未知错误'), 'err'); return null; }
      toast(okTitle || tt('已保存'), [r.note, r.warning].filter(Boolean).join(' '), r.warning ? 'warn' : 'ok');
      return r;
    } finally { state.busy = false; }
  }
  async function loadCharacters() {
    var r = await api('/api/charadmin/characters');
    if (!r || !r.ok) {
      toast(tt('读取失败'), (r && r.error) || tt('未知错误'), 'err');
      state.characters = [];
    } else {
      var d = normCharacters(r);
      state.characters = d.characters; state.machines = d.machines;
      state.world = d.world; state.buffs = d.buffs; state.warps = d.warps;
      state.remote = d.remote; state.remoteNote = d.note;
    }
    state.loaded.characters = true;
  }
  function detailsOf(el) { return el.closest ? el.closest('details') : null; }
  function inputVal(scope, sel) { var el = scope && scope.querySelector(sel); return el ? el.value : ''; }
  function inputNum(scope, sel) {
    var v = inputVal(scope, sel);
    if (v === '' || !isFinite(Number(v))) return null;
    return Number(v);
  }

  function bindEvents(view) {
    if (view.dataset.caBound === '1') return;
    view.dataset.caBound = '1';
    view.addEventListener('toggle', function (e) {
      var d = e.target;
      if (d && d.dataset && d.dataset.caItem) state.openItems[d.dataset.caItem] = !!d.open;
    }, true);
    view.addEventListener('input', function (e) {
      if (e.target.matches('[data-ca-query]')) { state.query = e.target.value; paintCharacters(); }
      if (e.target.matches('[data-ca-economy-query]')) { state.economyQuery = e.target.value; paintEconomy(); }
    });
    view.addEventListener('change', function (e) {
      if (e.target.matches('[data-ca-online-only]')) { state.onlineOnly = e.target.checked; paintCharacters(); }
      if (e.target.matches('[data-ca-sync-all]')) {
        state.syncAll = e.target.checked;
        view.querySelectorAll('[data-ca-machine]').forEach(function (cb) {
          cb.checked = state.syncAll || !!state.machineSel[cb.dataset.caMachine];
          cb.disabled = state.syncAll;
        });
      }
      if (e.target.matches('[data-ca-machine]')) state.machineSel[e.target.dataset.caMachine] = e.target.checked;
    });
    view.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('h3.ca-toggle')) {
        e.preventDefault(); e.target.click();
      }
    });
    view.addEventListener('click', async function (e) {
      var t = e.target;
      var toggle = t.closest && t.closest('[data-ca-toggle]');
      if (toggle && !t.closest('button,a,input,select,label')) {
        var cardEl = toggle.closest('.ca-card');
        var id = toggle.dataset.caToggle;
        var collapsed = cardEl.classList.toggle('is-collapsed');
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        setCardCollapsed(id, collapsed);
        if (!collapsed) {
          if (id === 'economy' && !state.loaded.economy) loadEconomy();
          if (id.indexOf('manage-') === 0) {
            var kind = id.slice('manage-'.length);
            if (!state.loaded['manage:' + kind]) loadManage(kind);
          }
        }
        return;
      }
      if (t.closest('[data-ca-refresh]')) { state.loaded = {}; return state.mode === 'world' ? renderWorldCard(view) : render(view); }

      var slotBtn = t.closest('[data-ca-slot]');
      if (slotBtn) {
        state.selectedSlot = { charId: slotBtn.dataset.char, section: slotBtn.dataset.section, slot: num(slotBtn.dataset.slot) };
        /* 原地更新选中态与编辑器，不整表重绘，免得把用户已填的数值/字段冲掉 */
        var det = detailsOf(slotBtn);
        if (det) {
          det.querySelectorAll('.ca-slot.ca-sel').forEach(function (x) { x.classList.remove('ca-sel'); });
          slotBtn.classList.add('ca-sel');
          var wrap = det.querySelector('[data-ca-slot-editor-wrap]');
          var ch = charById(slotBtn.dataset.char);
          if (wrap && ch) wrap.outerHTML = slotEditorHtml(ch);
        }
        return;
      }
      var saveValues = t.closest('[data-ca-save-values]');
      if (saveValues) {
        var c1 = charById(saveValues.dataset.char); var d1 = detailsOf(saveValues);
        var vals = { hp: inputNum(d1, '[data-ca-hp]'), maxHp: inputNum(d1, '[data-ca-maxhp]'),
          mp: inputNum(d1, '[data-ca-mp]'), maxMp: inputNum(d1, '[data-ca-maxmp]') };
        if (Object.keys(vals).some(function (k) { return vals[k] === null; })) return toast(tt('填个有效数字'), '', 'err');
        if (await post('/api/charadmin/character/update',
          { id: c1.id, name: c1.name, account: c1.account, changes: vals })) { await loadCharacters(); paintCharacters(); }
        return;
      }
      var onlineBtn = t.closest('[data-ca-online]');
      if (onlineBtn) {
        var c2 = charById(onlineBtn.dataset.char); var d2 = detailsOf(onlineBtn);
        var act = onlineBtn.dataset.caOnline;
        var body = { player: c2.name, account: c2.account };
        if (act === 'godmode-on' || act === 'godmode-off') { body.action = 'godmode'; body.enabled = act === 'godmode-on'; }
        else if (act === 'buff') {
          body.action = 'buff';
          body.buffId = num(inputVal(d2, '[data-ca-buff]'));
          var sel = d2.querySelector('[data-ca-buff]');
          body.buffName = sel && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '';
          body.duration = inputNum(d2, '[data-ca-buff-secs]') || 300;
        } else body.action = act;
        if (await post('/api/charadmin/online/action', body, tt('已执行'))) { await loadCharacters(); paintCharacters(); }
        return;
      }
      var tpBtn = t.closest('[data-ca-tp]');
      if (tpBtn) {
        var c3 = charById(tpBtn.dataset.char); var d3 = detailsOf(tpBtn);
        var tp = { action: 'teleport', player: c3.name, account: c3.account, targetType: tpBtn.dataset.caTp };
        if (tp.targetType === 'player') tp.target = inputVal(d3, '[data-ca-tp-player]');
        if (tp.targetType === 'warp') tp.target = inputVal(d3, '[data-ca-tp-warp]');
        if (tp.targetType === 'xy') {
          tp.x = inputNum(d3, '[data-ca-tp-x]'); tp.y = inputNum(d3, '[data-ca-tp-y]');
          if (tp.x === null || tp.y === null) return toast(tt('填个有效数字'), '', 'err');
        }
        if (await post('/api/charadmin/online/action', tp, tt('已执行'))) { await loadCharacters(); paintCharacters(); }
        return;
      }
      var slotSave = t.closest('[data-ca-slot-save],[data-ca-slot-clear]');
      if (slotSave) {
        var c4 = charById(slotSave.dataset.char);
        if (!state.selectedSlot || state.selectedSlot.charId !== c4.id) return toast(tt('先点一个格子'), '', 'err');
        var d4 = detailsOf(slotSave);
        var clear = slotSave.hasAttribute('data-ca-slot-clear');
        var itemRaw = clear ? '' : inputVal(d4, '[data-ca-slot-item]').trim();
        var isId = /^\d+$/.test(itemRaw);
        var slotItem = {
          section: state.selectedSlot.section, slot: state.selectedSlot.slot,
          netID: clear ? 0 : (isId ? num(itemRaw) : null),
          name: clear || isId ? '' : itemRaw,
          stack: clear ? 0 : (inputNum(d4, '[data-ca-slot-stack]') || 1),
          prefix: clear ? 0 : (inputNum(d4, '[data-ca-slot-prefix]') || 0)
        };
        if (await post('/api/charadmin/character/update',
          { id: c4.id, name: c4.name, account: c4.account, changes: { inventory: [slotItem] } })) {
          await loadCharacters(); paintCharacters();
        }
        return;
      }
      var saveFields = t.closest('[data-ca-save-fields]');
      if (saveFields) {
        var c5 = charById(saveFields.dataset.char); var d5 = detailsOf(saveFields);
        var fields = {
          name: inputVal(d5, '[data-ca-f-name]').trim(),
          account: inputVal(d5, '[data-ca-f-account]').trim(),
          group: inputVal(d5, '[data-ca-f-group]').trim(),
          tempGroup: inputVal(d5, '[data-ca-f-tempgroup]').trim(),
          home: inputVal(d5, '[data-ca-f-home]').trim()
        };
        d5.querySelectorAll('[data-ca-field]').forEach(function (el) {
          var k = el.dataset.caField;
          if (el.type === 'checkbox') fields[k] = !!el.checked;
          else if (typeof c5.fields[k] === 'number') fields[k] = el.value === '' ? null : num(el.value);
          else fields[k] = el.value;
        });
        if (await post('/api/charadmin/character/update',
          { id: c5.id, name: c5.name, account: c5.account, changes: { fields: fields } })) {
          await loadCharacters(); paintCharacters();
        }
        return;
      }
      var ecoBtn = t.closest('[data-ca-eco]');
      if (ecoBtn) {
        var d6 = detailsOf(ecoBtn);
        var amount = inputNum(d6, '[data-ca-eco-amount]');
        if (amount === null) return toast(tt('填个有效数字'), '', 'err');
        var ecoBody = { action: ecoBtn.dataset.caEco, id: ecoBtn.dataset.id, name: ecoBtn.dataset.name, account: ecoBtn.dataset.name, amount: amount };
        if (ecoBody.action === 'transfer') ecoBody.to = inputVal(d6, '[data-ca-eco-to]').trim();
        if (await post('/api/charadmin/economy', ecoBody)) loadEconomy();
        return;
      }
      var mgPage = t.closest('[data-ca-manage-page]');
      if (mgPage) {
        if (!mgPage.disabled) loadManage(mgPage.dataset.caManagePage, num(mgPage.dataset.page, 1));
        return;
      }
      var mgCreate = t.closest('[data-ca-manage-create-btn]');
      if (mgCreate) {
        var kind1 = mgCreate.dataset.caManageCreateBtn;
        var def1 = MANAGE_KINDS.filter(function (m) { return m.kind === kind1; })[0];
        var box1 = view.querySelector('[data-ca-manage-create="' + kind1 + '"]');
        if (await post('/api/charadmin/manage/' + encodeURIComponent(kind1),
          { action: 'create', item: collectManage(box1, def1) })) {
          /* 新封禁排在末尾，跳末页才看得到刚建的那条 */
          loadManage(kind1, kind1 === 'bans' ? 'last' : undefined);
        }
        return;
      }
      var mgSave = t.closest('[data-ca-manage-save]');
      if (mgSave) {
        var kind2 = mgSave.dataset.caManageSave;
        var def2 = MANAGE_KINDS.filter(function (m) { return m.kind === kind2; })[0];
        var box2 = mgSave.closest('details').querySelector('[data-ca-manage-edit]');
        if (await post('/api/charadmin/manage/' + encodeURIComponent(kind2),
          { action: 'update', id: mgSave.dataset.id, item: collectManage(box2, def2) })) loadManage(kind2);
        return;
      }
      var mgDel = t.closest('[data-ca-manage-del]');
      if (mgDel) {
        var ok = await confirmBox(tt('确认删除这一条？'), '<p>' + esc(tt('删除这一条')) + '</p>', tt('删除'));
        if (!ok) return;
        if (await post('/api/charadmin/manage/' + encodeURIComponent(mgDel.dataset.caManageDel),
          { action: 'delete', id: mgDel.dataset.id })) loadManage(mgDel.dataset.caManageDel);
        return;
      }
      var wTime = t.closest('[data-ca-world-time]');
      if (wTime) return post('/api/charadmin/world', { action: 'time', value: wTime.dataset.caWorldTime }, tt('已执行'));
      if (t.closest('[data-ca-world-custom-time-btn]')) {
        var v = inputVal(view, '[data-ca-world-custom-time]').trim();
        if (!/^\d{1,2}:\d{2}$/.test(v)) return toast(tt('格式不对'), tt('像 13:45 这样填'), 'err');
        return post('/api/charadmin/world', { action: 'time', value: v }, tt('已执行'));
      }
      var wToggle = t.closest('[data-ca-world-toggle]');
      if (wToggle) return post('/api/charadmin/world',
        { action: wToggle.dataset.caWorldToggle, enabled: wToggle.dataset.enabled === '1' }, tt('已执行'));
      if (t.closest('[data-ca-world-invasion-btn]')) {
        var inv = inputVal(view, '[data-ca-world-invasion]');
        var okI = await confirmBox(tt('发起入侵'), '<p>' + esc(inv) + '</p>', tt('发起入侵'));
        if (okI) return post('/api/charadmin/world', { action: 'invasion', value: inv }, tt('已执行'));
        return;
      }
      if (t.closest('[data-ca-world-boss-btn]')) {
        var boss = inputVal(view, '[data-ca-world-boss]');
        var okB = await confirmBox(tt('召唤 Boss'), '<p>' + esc(boss) + '</p>', tt('召唤'));
        if (okB) return post('/api/charadmin/world', { action: 'boss', value: boss }, tt('已执行'));
        return;
      }
      var wAct = t.closest('[data-ca-world-act]');
      if (wAct) return post('/api/charadmin/world', { action: wAct.dataset.caWorldAct }, tt('已执行'));
      if (t.closest('[data-ca-world-difficulty-btn]')) {
        var diff = inputVal(view, '[data-ca-world-difficulty]');
        var diffLabel = { normal: tt('普通'), expert: tt('专家'), master: tt('大师'), journey: tt('旅途') }[diff] || diff;
        var okD = await confirmBox(tt('世界难度'),
          '<p>' + esc(tt('把世界难度改成')) + ' ' + esc(diffLabel) + '（' + esc(diff) + '）？</p><p>' +
          esc(tt('随时可改，立即生效并自动存档。')) + '</p>',
          tt('应用难度'));
        if (okD) return post('/api/charadmin/world', { action: 'difficulty', value: diff }, tt('已执行'));
        return;
      }
      if (t.closest('[data-ca-world-wind-btn]')) {
        var wind = inputNum(view, '[data-ca-world-wind]');
        if (wind === null) return toast(tt('填个有效数字'), '', 'err');
        return post('/api/charadmin/world', { action: 'wind', value: wind }, tt('已执行'));
      }
    });
  }

  /* ---------------- 入口 ---------------- */
  async function render(view, opts) {
    state.mode = 'charadmin';
    opts = opts || {};
    if (!view) return;
    injectCss();
    if (typeof root.ensureItemNames === 'function') { try { await root.ensureItemNames(); } catch (e) { /* 忽略 */ } }
    state.root = view;
    view.innerHTML = skeletonHtml();
    bindEvents(view);
    if (!opts.keepData || !state.loaded.characters) await loadCharacters();
    if (state.root !== view) return; /* 期间又挂了别的容器，旧渲染作废 */
    if (state.remote) {
      /* 远程世界：离线编辑整页隐藏，只留说明与在线操作入口，不再逐项报读取失败 */
      view.innerHTML = '<div class="ca-wrap"><div class="card ca-card" data-c-col-ready="1">' +
        '<h3><span class="dot"></span>' + esc(tt('远程世界')) + '</h3>' +
        '<div class="note" data-u="u117">' + esc(state.remoteNote || tt('当前世界在远程机器上，离线编辑已隐藏；世界控制和在线操作走 REST 在线执行。')) + '</div>' +
        '<div class="btn-row" data-u="u16">' +
        '<a class="btn small primary" href="#/world">' + esc(tt('去世界管理（世界控制 / 命令框）')) + '</a>' +
        '<a class="btn small ghost" href="#/players">' + esc(tt('在线操作去「在线玩家」页')) + '</a>' +
        '<button class="btn small ghost" type="button" data-ca-refresh>' + esc(tt('刷新')) + '</button>' +
        '</div></div></div>';
      bindEvents(view);
      return;
    }
    /* 机器列表回来后重绘同步条（保留勾选与展开状态） */
    var wrap = view.querySelector('.ca-wrap');
    if (wrap) {
      var fresh = document.createElement('div');
      fresh.innerHTML = syncBarHtml();
      wrap.replaceChild(fresh.firstChild, wrap.firstChild);
      var sub = view.querySelector('[data-ca-card="characters"] .sub');
      if (sub) sub.textContent = tt('共 {n} 个角色', { n: state.characters.length });
    }
    paintCharacters();
    if (!cardCollapsed('economy') && !state.loaded.economy) loadEconomy();
    else if (state.loaded.economy) paintEconomy();
    MANAGE_KINDS.forEach(function (m) {
      if (!cardCollapsed('manage-' + m.kind) && !state.loaded['manage:' + m.kind]) loadManage(m.kind);
      else if (state.loaded['manage:' + m.kind]) paintManage(m.kind);
    });
  }
  /* 世界控制卡：挂到「世界」页，不再放经济与区域页 */
  async function renderWorldCard(view) {
    if (!view) return;
    state.mode = 'world';
    injectCss();
    state.root = view;
    view.innerHTML = '<div class="ca-wrap">' + syncBarHtml() + card('world', '世界控制', '', worldHtml()) + '</div>';
    bindEvents(view);
    await loadCharacters(); /* 每次都问：切换世界后远程/本机标记不能用旧缓存 */
    if (state.root !== view) return;
    var wrap = view.querySelector('.ca-wrap');
    if (wrap) {
      var fresh = document.createElement('div');
      fresh.innerHTML = syncBarHtml();
      wrap.replaceChild(fresh.firstChild, wrap.firstChild);
      if (state.remote && !wrap.querySelector('[data-ca-remote-note]')) {
        var note = document.createElement('div');
        note.className = 'note';
        note.setAttribute('data-ca-remote-note', '1');
        note.textContent = state.remoteNote || tt('当前世界在远程机器上，下面操作走 REST 在线执行；离线编辑已隐藏。');
        wrap.insertBefore(note, wrap.children[1] || null);
      }
    }
  }
  function mount(el) { return render(el); }

  root.CharAdmin = {
    render: render, renderWorldCard: renderWorldCard, mount: mount, tt: tt, registerI18n: registerI18n,
    i18nRows: CA_I18N_ROWS, i18nLangs: CA_LANGS,
    _test: { normCharacters: normCharacters, normCharacter: normCharacter, syncPayload: syncPayload, state: state,
      skeletonHtml: skeletonHtml, characterHtml: characterHtml, worldHtml: worldHtml }
  };
  root.renderCharAdmin = render;
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CharAdmin;
})();

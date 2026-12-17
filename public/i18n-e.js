/* 语言包 E：Español / Français / Deutsch / Português / 한국어 / Tiếng Việt
 * 第二批：表头、常用按钮与状态（每语言 40 条核心，其余回退中文） */
(function () {
  var D = (window.PlazaI18N_DICT = window.PlazaI18N_DICT || {});

  function add(code, obj) {
    var t = D[code] || (D[code] = {});
    for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) t[k] = obj[k];
  }

  add('es', {
    '执行': 'Ejecutar', '注意': 'Nota', '正常': 'Correcto', '菜单': 'Menú', '打开菜单': 'Abrir menú',
    '有新版本': 'Hay actualización', 'TShock 未连接': 'TShock sin conectar', '检查中…': 'Comprobando…',
    '已运行': 'En marcha', '已停止': 'Detenido', '操作': 'Acciones', '名称': 'Nombre', '状态': 'Estado',
    '端口': 'Puerto', '路径': 'Ruta', '版本': 'Versión', '大小': 'Tamaño', '时间': 'Hora',
    '类型': 'Tipo', '说明': 'Notas', '详情': 'Detalles', '目录': 'Carpeta', '文件': 'Archivo',
    '备份': 'Copia', '日志': 'Registro', '命令': 'Comando', '配置': 'Configuración', '连接': 'Conectar',
    '令牌': 'Token', '清空': 'Vaciar', '测试': 'Probar', '应用': 'Aplicar', '导出': 'Exportar',
    '导入': 'Importar', '查看': 'Ver', '打开': 'Abrir', '成功': 'Hecho', '失败': 'Error',
    '未知': 'Desconocido', '总览': 'Resumen', '开始生成': 'Generar', '人数上限': 'Máx. jugadores'
  });

  add('fr', {
    '执行': 'Exécuter', '注意': 'Note', '正常': 'Normal', '菜单': 'Menu', '打开菜单': 'Ouvrir le menu',
    '有新版本': 'Mise à jour dispo', 'TShock 未连接': 'TShock non connecté', '检查中…': 'Vérification…',
    '已运行': 'En marche', '已停止': 'Arrêté', '操作': 'Actions', '名称': 'Nom', '状态': 'État',
    '端口': 'Port', '路径': 'Chemin', '版本': 'Version', '大小': 'Taille', '时间': 'Heure',
    '类型': 'Type', '说明': 'Notes', '详情': 'Détails', '目录': 'Dossier', '文件': 'Fichier',
    '备份': 'Sauvegarde', '日志': 'Journal', '命令': 'Commande', '配置': 'Configuration', '连接': 'Connexion',
    '令牌': 'Jeton', '清空': 'Vider', '测试': 'Tester', '应用': 'Appliquer', '导出': 'Exporter',
    '导入': 'Importer', '查看': 'Voir', '打开': 'Ouvrir', '成功': 'Réussi', '失败': 'Échec',
    '未知': 'Inconnu', '总览': 'Aperçu', '开始生成': 'Générer', '人数上限': 'Joueurs max'
  });

  add('de', {
    '执行': 'Ausführen', '注意': 'Hinweis', '正常': 'Normal', '菜单': 'Menü', '打开菜单': 'Menü öffnen',
    '有新版本': 'Update verfügbar', 'TShock 未连接': 'TShock nicht verbunden', '检查中…': 'Prüfe…',
    '已运行': 'Laufzeit', '已停止': 'Gestoppt', '操作': 'Aktionen', '名称': 'Name', '状态': 'Status',
    '端口': 'Port', '路径': 'Pfad', '版本': 'Version', '大小': 'Größe', '时间': 'Zeit',
    '类型': 'Typ', '说明': 'Notiz', '详情': 'Details', '目录': 'Ordner', '文件': 'Datei',
    '备份': 'Backup', '日志': 'Protokoll', '命令': 'Befehl', '配置': 'Konfiguration', '连接': 'Verbinden',
    '令牌': 'Token', '清空': 'Leeren', '测试': 'Testen', '应用': 'Anwenden', '导出': 'Exportieren',
    '导入': 'Importieren', '查看': 'Ansehen', '打开': 'Öffnen', '成功': 'Erfolg', '失败': 'Fehler',
    '未知': 'Unbekannt', '总览': 'Übersicht', '开始生成': 'Erzeugen', '人数上限': 'Max. Spieler'
  });

  add('pt', {
    '执行': 'Executar', '注意': 'Atenção', '正常': 'Normal', '菜单': 'Menu', '打开菜单': 'Abrir menu',
    '有新版本': 'Atualização disponível', 'TShock 未连接': 'TShock desconectado', '检查中…': 'Verificando…',
    '已运行': 'Em execução', '已停止': 'Parado', '操作': 'Ações', '名称': 'Nome', '状态': 'Status',
    '端口': 'Porta', '路径': 'Caminho', '版本': 'Versão', '大小': 'Tamanho', '时间': 'Hora',
    '类型': 'Tipo', '说明': 'Notas', '详情': 'Detalhes', '目录': 'Pasta', '文件': 'Arquivo',
    '备份': 'Backup', '日志': 'Log', '命令': 'Comando', '配置': 'Configuração', '连接': 'Conectar',
    '令牌': 'Token', '清空': 'Limpar', '测试': 'Testar', '应用': 'Aplicar', '导出': 'Exportar',
    '导入': 'Importar', '查看': 'Ver', '打开': 'Abrir', '成功': 'Sucesso', '失败': 'Falhou',
    '未知': 'Desconhecido', '总览': 'Visão geral', '开始生成': 'Gerar', '人数上限': 'Máx. jogadores'
  });

  add('ko', {
    '执行': '실행', '注意': '주의', '正常': '정상', '菜单': '메뉴', '打开菜单': '메뉴 열기',
    '有新版本': '새 버전 있음', 'TShock 未连接': 'TShock 미연결', '检查中…': '확인 중…',
    '已运行': '실행 시간', '已停止': '중지됨', '操作': '작업', '名称': '이름', '状态': '상태',
    '端口': '포트', '路径': '경로', '版本': '버전', '大小': '크기', '时间': '시간',
    '类型': '유형', '说明': '비고', '详情': '상세', '目录': '폴더', '文件': '파일',
    '备份': '백업', '日志': '로그', '命令': '명령', '配置': '설정', '连接': '연결',
    '令牌': '토큰', '清空': '비우기', '测试': '테스트', '应用': '적용', '导出': '내보내기',
    '导入': '가져오기', '查看': '보기', '打开': '열기', '成功': '성공', '失败': '실패',
    '未知': '알 수 없음', '总览': '개요', '开始生成': '생성 시작', '人数上限': '최대 인원'
  });

  add('vi', {
    '执行': 'Thực thi', '注意': 'Lưu ý', '正常': 'Bình thường', '菜单': 'Menu', '打开菜单': 'Mở menu',
    '有新版本': 'Có bản mới', 'TShock 未连接': 'TShock chưa kết nối', '检查中…': 'Đang kiểm tra…',
    '已运行': 'Đã chạy', '已停止': 'Đã dừng', '操作': 'Thao tác', '名称': 'Tên', '状态': 'Trạng thái',
    '端口': 'Cổng', '路径': 'Đường dẫn', '版本': 'Phiên bản', '大小': 'Kích thước', '时间': 'Thời gian',
    '类型': 'Loại', '说明': 'Ghi chú', '详情': 'Chi tiết', '目录': 'Thư mục', '文件': 'Tệp',
    '备份': 'Sao lưu', '日志': 'Nhật ký', '命令': 'Lệnh', '配置': 'Cấu hình', '连接': 'Kết nối',
    '令牌': 'Token', '清空': 'Xóa hết', '测试': 'Kiểm tra', '应用': 'Áp dụng', '导出': 'Xuất',
    '导入': 'Nhập', '查看': 'Xem', '打开': 'Mở', '成功': 'Thành công', '失败': 'Thất bại',
    '未知': 'Không rõ', '总览': 'Tổng quan', '开始生成': 'Tạo', '人数上限': 'Tối đa người chơi'
  });
  add('es', {
    '*本机 ': 'Este equipo ', '{n} 端口': 'Puerto {n}', '没在听': 'Sin escuchar', '终端': 'Terminal',
    '服务器目录': 'Carpeta del servidor', '多服切换 · 命令 / 进程 / 世界': 'Servidores · comandos / proceso / mundo',
    '开黑窗口（手动敲菜单）': 'Abrir ventana (menú manual)',
    '中世界': 'Mundo mediano', '小世界': 'Mundo pequeño', '大世界': 'Mundo grande',
    '经典': 'Clásico', '专家': 'Experto', '大师': 'Maestro', '旅行': 'Viaje',
    '腐化': 'Corrupción', '猩红': 'Carmesí', '随机': 'Aleatorio', '种子（留空随机）': 'Semilla (vacío = aleatoria)'
  });

  add('fr', {
    '*本机 ': 'Cet ordinateur ', '{n} 端口': 'Port {n}', '没在听': 'Pas en écoute', '终端': 'Terminal',
    '服务器目录': 'Dossier du serveur', '多服切换 · 命令 / 进程 / 世界': 'Serveurs · commandes / processus / monde',
    '开黑窗口（手动敲菜单）': 'Ouvrir la fenêtre (menu manuel)',
    '中世界': 'Monde moyen', '小世界': 'Petit monde', '大世界': 'Grand monde',
    '经典': 'Classique', '专家': 'Expert', '大师': 'Maître', '旅行': 'Voyage',
    '腐化': 'Corruption', '猩红': 'Cramoisi', '随机': 'Aléatoire', '种子（留空随机）': 'Graine (vide = aléatoire)'
  });

  add('de', {
    '*本机 ': 'Dieser Rechner ', '{n} 端口': 'Port {n}', '没在听': 'Nicht am Lauschen', '终端': 'Terminal',
    '服务器目录': 'Serverordner', '多服切换 · 命令 / 进程 / 世界': 'Server · Befehle / Prozess / Welt',
    '开黑窗口（手动敲菜单）': 'Fenster öffnen (Menü manuell)',
    '中世界': 'Mittlere Welt', '小世界': 'Kleine Welt', '大世界': 'Große Welt',
    '经典': 'Klassisch', '专家': 'Experte', '大师': 'Meister', '旅行': 'Reise',
    '腐化': 'Verderbnis', '猩红': 'Karmesin', '随机': 'Zufällig', '种子（留空随机）': 'Seed (leer = zufällig)'
  });

  add('pt', {
    '*本机 ': 'Este computador ', '{n} 端口': 'Porta {n}', '没在听': 'Sem escutar', '终端': 'Terminal',
    '服务器目录': 'Pasta do servidor', '多服切换 · 命令 / 进程 / 世界': 'Servidores · comandos / processo / mundo',
    '开黑窗口（手动敲菜单）': 'Abrir janela (menu manual)',
    '中世界': 'Mundo médio', '小世界': 'Mundo pequeno', '大世界': 'Mundo grande',
    '经典': 'Clássico', '专家': 'Especialista', '大师': 'Mestre', '旅行': 'Jornada',
    '腐化': 'Corrupção', '猩红': 'Carmesim', '随机': 'Aleatório', '种子（留空随机）': 'Semente (vazio = aleatória)'
  });

  add('ko', {
    '*本机 ': '이 PC ', '{n} 端口': '포트 {n}', '没在听': '대기 안 함', '终端': '터미널',
    '服务器目录': '서버 폴더', '多服切换 · 命令 / 进程 / 世界': '서버 · 명령 / 프로세스 / 월드',
    '开黑窗口（手动敲菜单）': '창 열기 (메뉴 직접 입력)',
    '中世界': '중간 월드', '小世界': '작은 월드', '大世界': '큰 월드',
    '经典': '클래식', '专家': '전문가', '大师': '마스터', '旅行': '여정',
    '腐化': '타락', '猩红': '크림슨', '随机': '무작위', '种子（留空随机）': '시드 (비우면 무작위)'
  });

  add('vi', {
    '*本机 ': 'Máy này ', '{n} 端口': 'Cổng {n}', '没在听': 'Không mở', '终端': 'Terminal',
    '服务器目录': 'Thư mục máy chủ', '多服切换 · 命令 / 进程 / 世界': 'Máy chủ · lệnh / tiến trình / thế giới',
    '开黑窗口（手动敲菜单）': 'Mở cửa sổ (tự nhập menu)',
    '中世界': 'Thế giới vừa', '小世界': 'Thế giới nhỏ', '大世界': 'Thế giới lớn',
    '经典': 'Cổ điển', '专家': 'Chuyên gia', '大师': 'Bậc thầy', '旅行': 'Hành trình',
    '腐化': 'Ô nhiễm', '猩红': 'Đỏ thẫm', '随机': 'Ngẫu nhiên', '种子（留空随机）': 'Seed (trống = ngẫu nhiên)'
  });
})();

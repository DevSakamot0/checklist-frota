// ============================================================
// GOOGLE APPS SCRIPT — Checklist de Veículos da Frota
// Backend: recebe POST, grava na planilha, salva PDF no Drive,
// e envia e-mail de notificação.
//
// INSTRUÇÕES DE IMPLANTAÇÃO:
// 1. Acesse https://script.google.com e crie um novo projeto.
// 2. Cole este código inteiro no editor (substitua o Code.gs padrão).
// 3. Ajuste as constantes CONFIG abaixo (SPREADSHEET_ID, etc.).
// 4. Clique em "Implantar" → "Nova implantação".
// 5. Tipo: "App da Web".
//    - Executar como: "Eu" (sua conta Google).
//    - Quem tem acesso: "Qualquer pessoa".
// 6. Copie a URL gerada e cole na constante APPS_SCRIPT_URL do app.js.
// 7. Na primeira execução, autorize as permissões solicitadas.
// ============================================================

// ---- CONFIGURAÇÃO ----
const CONFIG = {
  // ID da planilha Google Sheets (copie da URL: docs.google.com/spreadsheets/d/ESTE_ID/edit)
  // Deixe vazio para criar uma planilha automaticamente na primeira execução.
  SPREADSHEET_ID: '',

  // Nome da aba/sheet
  SHEET_NAME: 'Checklists',

  // Nome da pasta no Google Drive para salvar os PDFs
  DRIVE_FOLDER_NAME: 'Respostas Formulário',

  // E-mail de notificação
  NOTIFICATION_EMAIL: 'qualidade2.sak@gmail.com',

  // Nome da planilha a criar (se SPREADSHEET_ID estiver vazio)
  SPREADSHEET_NAME: 'Controle de Checklists - Frota'
};

// ---- COLUNAS DA PLANILHA ----
const SHEET_HEADERS = [
  'Timestamp',
  'Data/Hora',
  'Condutor',
  'Conferente',
  'Placa',
  'Modelo',
  'KM Atual',
  'Combustível',
  'Faróis e Lanternas', 'Obs. Faróis',
  'Setas e Pisca-Alerta', 'Obs. Setas',
  'Luz de Freio e Ré', 'Obs. Luz Freio',
  'Pneus', 'Obs. Pneus',
  'Estepe', 'Obs. Estepe',
  'Macaco e Chave de Roda', 'Obs. Macaco',
  'Limpadores', 'Obs. Limpadores',
  'Nível de Óleo e Água', 'Obs. Óleo/Água',
  'Freios', 'Obs. Freios',
  'Lataria e Pintura', 'Obs. Lataria',
  'Vidros e Retrovisores', 'Obs. Vidros',
  'Documentação (CRLV)', 'Obs. Documentação',
  'Higienização Interna', 'Obs. Higienização',
  'Observações Gerais',
  'Link PDF no Drive'
];

// Mapa de nomes de campos de inspeção (nome JS → nome legível)
const INSPECTION_FIELDS = [
  { key: 'farois',        label: 'Faróis e Lanternas' },
  { key: 'setas',         label: 'Setas e Pisca-Alerta' },
  { key: 'luzFreio',      label: 'Luz de Freio e Ré' },
  { key: 'pneus',         label: 'Pneus' },
  { key: 'estepe',        label: 'Estepe' },
  { key: 'macaco',        label: 'Macaco e Chave de Roda' },
  { key: 'limpadores',    label: 'Limpadores' },
  { key: 'oleoAgua',      label: 'Nível de Óleo e Água' },
  { key: 'freios',        label: 'Freios' },
  { key: 'lataria',       label: 'Lataria e Pintura' },
  { key: 'vidros',        label: 'Vidros e Retrovisores' },
  { key: 'documentacao',  label: 'Documentação (CRLV)' },
  { key: 'higienizacao',  label: 'Higienização Interna' }
];

// ============================================================
// doPost — Ponto de entrada da Web App
// ============================================================
function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents);
    const dados = payload.dados;
    const pdfBase64 = payload.pdfBase64;

    // 1) Salvar PDF no Google Drive
    const pdfFile = savePDFToDrive(pdfBase64, dados.placa, dados.dataHora);

    // 2) Registrar na planilha
    const pdfLink = pdfFile ? pdfFile.getUrl() : '';
    writeToSheet(dados, pdfLink);

    // 3) Enviar e-mail de notificação
    sendNotificationEmail(dados, pdfFile, pdfLink);

    return ContentService.createTextOutput(JSON.stringify({
      success: true,
      message: 'Checklist registrado com sucesso!',
      pdfUrl: pdfLink
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (error) {
    console.error('Erro no doPost:', error);
    return ContentService.createTextOutput(JSON.stringify({
      success: false,
      error: error.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

// ============================================================
// doGet — Teste / Health check
// ============================================================
function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    status: 'ok',
    service: 'Checklist de Veículos da Frota',
    timestamp: new Date().toISOString()
  })).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================
// GRAVAR NA PLANILHA
// ============================================================
function writeToSheet(dados, pdfLink) {
  const ss = getOrCreateSpreadsheet();
  let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);

  // Criar aba e cabeçalhos se não existir
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.SHEET_NAME);
    sheet.appendRow(SHEET_HEADERS);
    // Formatar cabeçalho
    const headerRange = sheet.getRange(1, 1, 1, SHEET_HEADERS.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#1e3a5f');
    headerRange.setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  }

  // Montar linha de dados
  const row = [
    new Date().toISOString(),
    dados.dataHora || '',
    dados.condutor || '',
    dados.conferente || '',
    dados.placa || '',
    dados.modelo || '',
    dados.kmAtual || '',
    dados.combustivel || ''
  ];

  // Itens de inspeção (status + observação)
  INSPECTION_FIELDS.forEach(function(field) {
    const statusKey = field.key;
    const obsKey = field.key + '_obs';
    row.push(dados[statusKey] || '');
    row.push(dados[obsKey] || '');
  });

  // Observações gerais e link PDF
  row.push(dados.observacoes || '');
  row.push(pdfLink);

  sheet.appendRow(row);

  // Auto-resize colunas (somente nas primeiras 8 colunas para performance)
  for (var i = 1; i <= 8; i++) {
    sheet.autoResizeColumn(i);
  }
}

// ============================================================
// SALVAR PDF NO GOOGLE DRIVE
// ============================================================
function savePDFToDrive(pdfBase64, placa, dataHora) {
  if (!pdfBase64) {
    console.warn('Nenhum PDF recebido no payload.');
    return null;
  }

  const folder = getOrCreateFolder(CONFIG.DRIVE_FOLDER_NAME);

  // Decodificar base64 → Blob
  const pdfDecoded = Utilities.base64Decode(pdfBase64);
  const blob = Utilities.newBlob(pdfDecoded, 'application/pdf');

  // Nomear arquivo: "Checklist - [PLACA] - yyyy-MM-dd_HH-mm.pdf"
  const placaFormatada = (placa || 'SEM-PLACA').toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const dataFormatada = formatDateForFilename(dataHora);
  const fileName = 'Checklist - ' + placaFormatada + ' - ' + dataFormatada + '.pdf';
  blob.setName(fileName);

  const file = folder.createFile(blob);
  file.setDescription('Checklist de inspeção do veículo ' + placaFormatada + ' — gerado automaticamente.');

  console.log('PDF salvo: ' + fileName + ' → ' + file.getUrl());
  return file;
}

// ============================================================
// ENVIAR E-MAIL DE NOTIFICAÇÃO
// ============================================================
function sendNotificationEmail(dados, pdfFile, pdfLink) {
  const placa = (dados.placa || 'N/A').toUpperCase();
  const subject = '📩 Novo Checklist de Veículo - ' + placa;

  // Montar resumo dos itens não conformes
  var naoConformes = [];
  INSPECTION_FIELDS.forEach(function(field) {
    if (dados[field.key] === 'Não Conforme') {
      var obs = dados[field.key + '_obs'] || 'Sem detalhes';
      naoConformes.push('• ' + field.label + ': ' + obs);
    }
  });

  var htmlBody = '<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">';
  htmlBody += '<div style="background:#1e3a5f;color:white;padding:20px;border-radius:8px 8px 0 0;text-align:center">';
  htmlBody += '<h2 style="margin:0">📋 Novo Checklist de Veículo</h2>';
  htmlBody += '<p style="margin:4px 0 0;opacity:0.8;font-size:14px">Relatório gerado automaticamente</p></div>';

  htmlBody += '<div style="background:#f9fafb;padding:20px;border:1px solid #e5e7eb;border-top:0">';

  // Dados de identificação
  htmlBody += '<h3 style="color:#1e3a5f;margin:0 0 12px">Identificação</h3>';
  htmlBody += '<table style="width:100%;border-collapse:collapse;font-size:14px">';
  htmlBody += emailRow('Data/Hora', dados.dataHora);
  htmlBody += emailRow('Condutor', dados.condutor);
  htmlBody += emailRow('Conferente', dados.conferente);
  htmlBody += emailRow('Placa', placa);
  htmlBody += emailRow('Modelo', dados.modelo);
  htmlBody += emailRow('KM Atual', dados.kmAtual);
  htmlBody += emailRow('Combustível', dados.combustivel);
  htmlBody += '</table>';

  // Itens não conformes
  if (naoConformes.length > 0) {
    htmlBody += '<div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;padding:12px;margin:16px 0">';
    htmlBody += '<h3 style="color:#991b1b;margin:0 0 8px">⚠️ Itens Não Conformes (' + naoConformes.length + ')</h3>';
    htmlBody += '<p style="color:#991b1b;font-size:13px;margin:0;white-space:pre-line">' + naoConformes.join('\n') + '</p></div>';
  } else {
    htmlBody += '<div style="background:#d1fae5;border:1px solid #6ee7b7;border-radius:8px;padding:12px;margin:16px 0">';
    htmlBody += '<p style="color:#065f46;margin:0;font-weight:bold">✅ Todos os itens estão conformes.</p></div>';
  }

  // Observações gerais
  if (dados.observacoes) {
    htmlBody += '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:12px;margin:16px 0">';
    htmlBody += '<h3 style="color:#1e3a5f;margin:0 0 4px">📝 Observações</h3>';
    htmlBody += '<p style="font-size:13px;margin:0">' + dados.observacoes + '</p></div>';
  }

  // Link do PDF
  if (pdfLink) {
    htmlBody += '<div style="text-align:center;margin:20px 0">';
    htmlBody += '<a href="' + pdfLink + '" style="display:inline-block;background:#1e3a5f;color:white;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;font-size:14px">📄 Abrir PDF no Drive</a></div>';
  }

  htmlBody += '</div>';
  htmlBody += '<div style="background:#f3f4f6;padding:12px;border-radius:0 0 8px 8px;border:1px solid #e5e7eb;border-top:0;text-align:center;font-size:11px;color:#9ca3af">';
  htmlBody += 'Gerado pelo Sistema de Checklist de Frota • ' + new Date().toLocaleString('pt-BR') + '</div></div>';

  // Enviar e-mail
  var emailOptions = {
    htmlBody: htmlBody,
    name: 'Sistema de Checklist de Frota'
  };

  // Anexar PDF se disponível
  if (pdfFile) {
    emailOptions.attachments = [pdfFile.getAs('application/pdf')];
  }

  MailApp.sendEmail(CONFIG.NOTIFICATION_EMAIL, subject, 'Novo checklist recebido para o veículo ' + placa + '. Abra o e-mail em HTML para ver os detalhes.', emailOptions);

  console.log('E-mail enviado para: ' + CONFIG.NOTIFICATION_EMAIL);
}

// ============================================================
// FUNÇÕES AUXILIARES
// ============================================================

/**
 * Obtém ou cria a planilha de controle.
 */
function getOrCreateSpreadsheet() {
  if (CONFIG.SPREADSHEET_ID) {
    return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  }

  // Verificar se a planilha já foi criada anteriormente (usando PropertiesService)
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty('CHECKLIST_SPREADSHEET_ID');

  if (savedId) {
    try {
      return SpreadsheetApp.openById(savedId);
    } catch (e) {
      console.warn('Planilha salva não encontrada, criando nova...');
    }
  }

  // Criar nova planilha
  var ss = SpreadsheetApp.create(CONFIG.SPREADSHEET_NAME);
  props.setProperty('CHECKLIST_SPREADSHEET_ID', ss.getId());
  console.log('Planilha criada: ' + ss.getUrl());
  return ss;
}

/**
 * Obtém ou cria a pasta no Drive.
 */
function getOrCreateFolder(folderName) {
  var folders = DriveApp.getFoldersByName(folderName);
  if (folders.hasNext()) {
    return folders.next();
  }
  var newFolder = DriveApp.createFolder(folderName);
  console.log('Pasta criada no Drive: ' + folderName);
  return newFolder;
}

/**
 * Formata a data para nome de arquivo: yyyy-MM-dd_HH-mm
 */
function formatDateForFilename(dateStr) {
  try {
    var d = dateStr ? new Date(dateStr) : new Date();
    var yyyy = d.getFullYear();
    var MM = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    var HH = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return yyyy + '-' + MM + '-' + dd + '_' + HH + '-' + mm;
  } catch (e) {
    return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd_HH-mm');
  }
}

/**
 * Gera uma linha da tabela do e-mail.
 */
function emailRow(label, value) {
  return '<tr><td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;font-weight:bold;color:#374151;width:35%">' + label + '</td><td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;color:#1f2937">' + (value || 'N/A') + '</td></tr>';
}

// ============================================================
// TESTE LOCAL — Execute esta função para verificar a planilha
// ============================================================
function testSetup() {
  var ss = getOrCreateSpreadsheet();
  console.log('Planilha URL: ' + ss.getUrl());

  var folder = getOrCreateFolder(CONFIG.DRIVE_FOLDER_NAME);
  console.log('Pasta Drive URL: ' + folder.getUrl());

  console.log('Quota de e-mail restante: ' + MailApp.getRemainingDailyQuota());
  console.log('Tudo configurado corretamente!');
}

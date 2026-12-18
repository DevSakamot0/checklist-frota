
'use strict';

const CONFIG = {
  // Cole aqui a URL da Web App do Google Apps Script (doPost)
  APPS_SCRIPT_URL: '',

  // Salvamento automático em C:\PDF_CHECKLIST via server.ps1
  SAVE_LOCAL_PDF: true,
  LOCAL_SAVE_ENDPOINT: './save-pdf',

  // Compressão de imagens
  IMAGE_MAX_SIZE: 1280,       // largura ou altura máxima em pixels
  IMAGE_QUALITY: 0.8,         // qualidade JPEG (0-1)

  // Auto-save
  AUTOSAVE_KEY: 'checklist_draft',
  AUTOSAVE_INTERVAL_MS: 3000, // salvar rascunho a cada 3s

  // IndexedDB
  DB_NAME: 'ChecklistFrotaDB',
  DB_VERSION: 1,
  STORE_NAME: 'pendingChecklists',

  // Sync
  SYNC_RETRY_MS: 30000        // tentar re-sincronizar a cada 30s
};

const FORM_SCHEMA = {
  steps: [
    {
      id: 'identificacao',
      title: 'Identificação do Veículo',
      subtitle: 'Dados do veículo e condutor responsável',
      icon: '🚗',
      fields: [
        { name: 'condutor', type: 'text', label: 'Nome do Condutor', placeholder: 'Digite o nome completo', required: true },
        { name: 'conferente', type: 'text', label: 'Nome do Conferente', placeholder: 'Digite o nome completo', required: true },
        { name: 'placa', type: 'text', label: 'Placa do Veículo', placeholder: 'ABC-1234 ou ABC1D23', mask: 'placa', required: true, maxlength: 8 },
        { name: 'modelo', type: 'text', label: 'Modelo / Veículo', placeholder: 'Ex: Volkswagen Polo 2025', required: true },
        { name: 'kmAtual', type: 'number', label: 'KM Atual', placeholder: '0', required: true, min: 0 },
      ]
    },
    {
      id: 'inspecao',
      title: 'Inspeção do Veículo',
      subtitle: 'Verifique cada item de segurança e funcionamento',
      icon: '🔍',
      fields: [
        { name: 'pneus', type: 'inspection', label: 'Pneus (Calibragem e Estado)' },
        { name: 'estepe', type: 'inspection', label: 'Estepe' },
        { name: 'macaco', type: 'inspection', label: 'Macaco e Chave de Roda' },
        { name: 'limpadores', type: 'inspection', label: 'Limpadores de Para-brisa' },
        { name: 'lataria', type: 'inspection', label: 'Lataria e Pintura' },
        { name: 'vidros', type: 'inspection', label: 'Vidros e Retrovisores' },
      ]
    },
    {
      id: 'evidencias',
      title: 'Registro Fotográfico',
      subtitle: 'Capture evidências visuais do estado do veículo',
      icon: '📷',
      fields: [
        { name: 'fotoFrente', type: 'photo', label: 'Frente do Veículo', required: true },
        { name: 'fotoTraseira', type: 'photo', label: 'Traseira do Veículo', required: true },
        { name: 'fotoDireita', type: 'photo', label: 'Lateral Direita', required: true },
        { name: 'fotoEsquerda', type: 'photo', label: 'Lateral Esquerda', required: true },
        { name: 'fotoPainel', type: 'photo', label: 'Painel (KM / Combustível)', required: true },
        { name: 'fotoPortaMalas', type: 'photo', label: 'Porta-Malas (Macaco e Chave de Roda)', required: true },
        { name: 'fotoEstepe', type: 'photo', label: 'Estepe', required: true },
        { name: 'fotoRodaDianteiraEsquerda', type: 'photo', label: 'Roda Dianteira Esquerda', required: true },
        { name: 'fotoRodaDianteiraDireita', type: 'photo', label: 'Roda Dianteira Direita', required: true },
        { name: 'fotoRodaTraseiraEsquerda', type: 'photo', label: 'Roda Traseira Esquerda', required: true },
        { name: 'fotoRodaTraseiraDireita', type: 'photo', label: 'Roda Traseira Direita', required: true },
        { name: 'fotoAvarias', type: 'photo', label: 'Avarias (opcional)', required: false }
      ]
    },
    {
      id: 'assinaturas',
      title: 'Assinaturas e Envio',
      subtitle: 'Finalize com as assinaturas e observações',
      icon: '✍️',
      fields: [
        { name: 'observacoes', type: 'textarea', label: 'Observações Gerais', placeholder: 'Descreva observações adicionais, se houver...', required: false },
        { name: 'assinaturaConferente', type: 'signature', label: 'Assinatura do Conferente', required: true },
        { name: 'assinaturaCondutor', type: 'signature', label: 'Assinatura do Condutor', required: true }
      ]
    }
  ]
};

const AppState = {
  currentStep: 0,
  totalSteps: FORM_SCHEMA.steps.length,
  formData: {},
  photos: {},          // { fieldName: base64DataUrl }
  signatures: {},      // { fieldName: base64DataUrl }
  signaturePads: {},   // { fieldName: SignaturePad instance }
  isOnline: navigator.onLine,
  pendingCount: 0,
  lastPdfBlob: null,
  lastPdfBase64: null,
  deferredInstallPrompt: null,
  autosaveTimer: null,
  syncTimer: null
};

const DB = {
  _db: null,

  async open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(CONFIG.DB_NAME, CONFIG.DB_VERSION);

      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(CONFIG.STORE_NAME)) {
          db.createObjectStore(CONFIG.STORE_NAME, { keyPath: 'id', autoIncrement: true });
        }
      };

      request.onsuccess = (e) => {
        this._db = e.target.result;
        resolve(this._db);
      };

      request.onerror = (e) => {
        console.error('[DB] Erro ao abrir:', e.target.error);
        reject(e.target.error);
      };
    });
  },

  async getDB() {
    if (!this._db) await this.open();
    return this._db;
  },

  async save(checklist) {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFIG.STORE_NAME, 'readwrite');
      const store = tx.objectStore(CONFIG.STORE_NAME);
      const request = store.add({ ...checklist, createdAt: new Date().toISOString() });
      request.onsuccess = () => resolve(request.result);
      request.onerror = (e) => reject(e.target.error);
    });
  },

  async getAll() {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFIG.STORE_NAME, 'readonly');
      const store = tx.objectStore(CONFIG.STORE_NAME);
      const request = store.getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = (e) => reject(e.target.error);
    });
  },

  async delete(id) {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFIG.STORE_NAME, 'readwrite');
      const store = tx.objectStore(CONFIG.STORE_NAME);
      const request = store.delete(id);
      request.onsuccess = () => resolve();
      request.onerror = (e) => reject(e.target.error);
    });
  },

  async clear() {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFIG.STORE_NAME, 'readwrite');
      const store = tx.objectStore(CONFIG.STORE_NAME);
      const request = store.clear();
      request.onsuccess = () => resolve();
      request.onerror = (e) => reject(e.target.error);
    });
  },

  async count() {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(CONFIG.STORE_NAME, 'readonly');
      const store = tx.objectStore(CONFIG.STORE_NAME);
      const request = store.count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = (e) => reject(e.target.error);
    });
  }
};

const ImageProcessor = {
  /**
   * Comprime e redimensiona uma imagem mantendo a proporção original.
   * @param {File} file - Arquivo de imagem
   * @returns {Promise<string>} - Base64 data URL da imagem comprimida
   */
  async compress(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          try {
            const result = this._resizeAndCompress(img);
            resolve(result);
          } catch (err) {
            reject(err);
          }
        };
        img.onerror = () => reject(new Error('Falha ao carregar a imagem.'));
        img.src = e.target.result;
      };
      reader.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
      reader.readAsDataURL(file);
    });
  },

  /**
   * Redimensiona mantendo proporção e comprime em JPEG.
   * @param {HTMLImageElement} img
   * @returns {string} base64 data URL
   */
  _resizeAndCompress(img) {
    const maxSize = CONFIG.IMAGE_MAX_SIZE;
    let { width, height } = img;

    // Calcular novas dimensões preservando proporção
    if (width > maxSize || height > maxSize) {
      const ratio = Math.min(maxSize / width, maxSize / height);
      width = Math.round(width * ratio);
      height = Math.round(height * ratio);
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    // Suavização de alta qualidade
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);

    return canvas.toDataURL('image/jpeg', CONFIG.IMAGE_QUALITY);
  }
};

class SignaturePad {
  constructor(canvasEl, options = {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.isDrawing = false;
    this.isEmpty = true;
    this.lastPoint = null;
    this.strokeColor = options.strokeColor || '#1e3a5f';
    this.strokeWidth = options.strokeWidth || 2.5;
    this.onChangeCallback = options.onChange || null;

    this._setupCanvas();
    this._bindEvents();
  }

  _setupCanvas() {
    // Ajustar resolução para DPR do device
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.scale(dpr, dpr);
    this.canvas.style.width = rect.width + 'px';
    this.canvas.style.height = rect.height + 'px';

    this.ctx.strokeStyle = this.strokeColor;
    this.ctx.lineWidth = this.strokeWidth;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
  }

  _bindEvents() {
    this.canvas.addEventListener('touchstart', (e) => this._onStart(e), { passive: false });
    this.canvas.addEventListener('touchmove', (e) => this._onMove(e), { passive: false });
    this.canvas.addEventListener('touchend', () => this._onEnd());
    this.canvas.addEventListener('touchcancel', () => this._onEnd());
    this.canvas.addEventListener('mousedown', (e) => this._onStart(e));
    this.canvas.addEventListener('mousemove', (e) => this._onMove(e));
    this.canvas.addEventListener('mouseup', () => this._onEnd());
    this.canvas.addEventListener('mouseleave', () => this._onEnd());

    window.addEventListener('resize', () => {
      if (!this.isEmpty) {
        const imgData = this.toDataURL();
        this._setupCanvas();
        this._restoreFromDataURL(imgData);
      } else {
        this._setupCanvas();
      }
    });
  }

  _getPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    if (e.touches && e.touches.length > 0) {
      return {
        x: e.touches[0].clientX - rect.left,
        y: e.touches[0].clientY - rect.top
      };
    }
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
  }

  _onStart(e) {
    e.preventDefault();
    this.isDrawing = true;
    this.lastPoint = this._getPoint(e);
    this.ctx.beginPath();
    this.ctx.moveTo(this.lastPoint.x, this.lastPoint.y);
  }

  _onMove(e) {
    if (!this.isDrawing) return;
    e.preventDefault();
    const point = this._getPoint(e);
    this.ctx.lineTo(point.x, point.y);
    this.ctx.stroke();
    this.ctx.beginPath();
    this.ctx.moveTo(point.x, point.y);
    this.lastPoint = point;
    this.isEmpty = false;
  }

  _onEnd() {
    if (!this.isDrawing) return;
    this.isDrawing = false;
    this.ctx.beginPath();

    if (!this.isEmpty) {
      this.canvas.closest('.signature-canvas-wrapper')?.classList.add('has-signature');
      this.canvas.closest('.signature-canvas-wrapper')?.classList.remove('has-error');
      if (this.onChangeCallback) this.onChangeCallback();
    }
  }

  clear() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.ctx.clearRect(0, 0, rect.width * dpr, rect.height * dpr);
    this.isEmpty = true;
    this.canvas.closest('.signature-canvas-wrapper')?.classList.remove('has-signature');
    if (this.onChangeCallback) this.onChangeCallback();
  }

  toDataURL() {
    if (this.isEmpty) return null;
    return this.canvas.toDataURL('image/png');
  }

  _restoreFromDataURL(dataUrl) {
    const img = new Image();
    img.onload = () => {
      const rect = this.canvas.getBoundingClientRect();
      this.ctx.drawImage(img, 0, 0, rect.width, rect.height);
      this.isEmpty = false;
      this.canvas.closest('.signature-canvas-wrapper')?.classList.add('has-signature');
    };
    img.src = dataUrl;
  }
}

const FormRenderer = {
  render() {
    FORM_SCHEMA.steps.forEach((step, index) => {
      const container = document.getElementById(`step-${index + 1}`);
      if (!container) return;

      let html = `
        <div class="section-header">
          <h2>${step.title}</h2>
          <p>${step.subtitle}</p>
        </div>
      `;

      step.fields.forEach((field) => {
        html += this._renderField(field);
      });

      container.innerHTML = html;
    });

    this._renderStepIndicators();
  },

  _renderField(field) {
    switch (field.type) {
      case 'text':
      case 'number':
      case 'datetime-local':
        return this._renderInput(field);
      case 'select':
        return this._renderSelect(field);
      case 'inspection':
        return this._renderInspection(field);
      case 'photo':
        return this._renderPhoto(field);
      case 'signature':
        return this._renderSignature(field);
      case 'textarea':
        return this._renderTextarea(field);
      default:
        return '';
    }
  },

  _renderInput(field) {
    const required = field.required ? '<span class="required-mark">*</span>' : '';
    const extraAttrs = [];
    if (field.placeholder) extraAttrs.push(`placeholder="${field.placeholder}"`);
    if (field.min !== undefined) extraAttrs.push(`min="${field.min}"`);
    if (field.maxlength) extraAttrs.push(`maxlength="${field.maxlength}"`);
    if (field.autoFill) extraAttrs.push('readonly');

    return `
      <div class="field-card" data-field="${field.name}">
        <label class="field-label" for="field-${field.name}">${field.label}${required}</label>
        <input type="${field.type}" id="field-${field.name}" name="${field.name}"
          class="field-input" ${extraAttrs.join(' ')}
          ${field.required ? 'required' : ''}>
        <p class="error-message">Este campo é obrigatório.</p>
      </div>
    `;
  },

  _renderSelect(field) {
    const required = field.required ? '<span class="required-mark">*</span>' : '';
    const options = field.options.map(opt =>
      `<option value="${opt.value}">${opt.label}</option>`
    ).join('');

    return `
      <div class="field-card" data-field="${field.name}">
        <label class="field-label" for="field-${field.name}">${field.label}${required}</label>
        <select id="field-${field.name}" name="${field.name}"
          class="field-input field-select"
          ${field.required ? 'required' : ''}>
          ${options}
        </select>
        ${field.name === 'combustivel' ? '<div class="fuel-gauge mt-2" id="fuel-gauge"><div class="fuel-segment"></div><div class="fuel-segment"></div><div class="fuel-segment"></div><div class="fuel-segment"></div></div>' : ''}
        <p class="error-message">Este campo é obrigatório.</p>
      </div>
    `;
  },

  _renderInspection(field) {
    return `
      <div class="inspection-card" data-field="${field.name}" id="inspection-${field.name}">
        <div class="inspection-label">${field.label}</div>
        <div class="inspection-options">
          <div class="inspection-option">
            <input type="radio" name="${field.name}" id="${field.name}-conforme" value="Conforme">
            <label for="${field.name}-conforme" class="opt-conforme">Conforme</label>
          </div>
          <div class="inspection-option">
            <input type="radio" name="${field.name}" id="${field.name}-nao-conforme" value="Não Conforme">
            <label for="${field.name}-nao-conforme" class="opt-nao-conforme">Não Conforme</label>
          </div>
          <div class="inspection-option">
            <input type="radio" name="${field.name}" id="${field.name}-na" value="N/A">
            <label for="${field.name}-na" class="opt-na">N/A</label>
          </div>
        </div>
        <div class="inspection-obs" id="obs-${field.name}">
          <textarea name="${field.name}_obs" id="field-${field.name}_obs"
            placeholder="Descreva o problema encontrado..." rows="2"></textarea>
        </div>
      </div>
    `;
  },

  _renderPhoto(field) {
    const required = field.required ? '<span class="required-mark">*</span>' : '';
    return `
      <div class="photo-card" data-field="${field.name}" id="photo-${field.name}">
        <div class="photo-label">${field.label}${required}</div>
        <div class="photo-capture-group" id="capture-btn-${field.name}">
          <label class="photo-capture-btn">
            <span>Tirar Foto</span>
            <input type="file" accept="image/*" capture="environment"
              id="input-${field.name}" data-field="${field.name}">
          </label>
          <label class="photo-capture-btn">
            <span>Galeria</span>
            <input type="file" accept="image/*"
              id="gallery-${field.name}" data-field="${field.name}">
          </label>
        </div>
        <div class="photo-preview-container" id="preview-${field.name}">
          <img class="photo-preview-img" id="img-${field.name}" alt="Preview ${field.label}">
          <div class="photo-actions">
            <button type="button" class="photo-action-btn retake" data-field="${field.name}" data-action="retake">
              Câmera
            </button>
            <button type="button" class="photo-action-btn retake" data-field="${field.name}" data-action="gallery">
              Galeria
            </button>
            <button type="button" class="photo-action-btn remove" data-field="${field.name}" data-action="remove">
              Remover
            </button>
          </div>
        </div>
      </div>
    `;
  },

  _renderSignature(field) {
    const required = field.required ? '<span class="required-mark">*</span>' : '';
    const now = new Date().toLocaleString('pt-BR');
    return `
      <div class="signature-block" data-field="${field.name}" id="sig-block-${field.name}">
        <div class="signature-label">${field.label}${required}</div>
        <div class="signature-date">Data: <span id="sig-date-${field.name}">${now}</span></div>
        <div class="signature-canvas-wrapper" id="sig-wrapper-${field.name}">
          <canvas class="signature-canvas" id="canvas-${field.name}"></canvas>
          <div class="signature-placeholder">Assine aqui</div>
          <div class="signature-line"></div>
        </div>
        <button type="button" class="signature-clear-btn" data-field="${field.name}">Limpar Assinatura</button>
        <p class="error-message" id="sig-error-${field.name}" style="display:none">Assinatura obrigatória.</p>
      </div>
    `;
  },

  _renderTextarea(field) {
    const required = field.required ? '<span class="required-mark">*</span>' : '';
    return `
      <div class="field-card" data-field="${field.name}">
        <label class="field-label" for="field-${field.name}">${field.label}${required}</label>
        <textarea id="field-${field.name}" name="${field.name}"
          class="field-textarea"
          placeholder="${field.placeholder || ''}"
          ${field.required ? 'required' : ''}
          rows="4"></textarea>
        <p class="error-message">Este campo é obrigatório.</p>
      </div>
    `;
  },

  _renderStepIndicators() {
    const container = document.getElementById('step-indicators');
    if (!container) return;

    let html = '';
    FORM_SCHEMA.steps.forEach((step, index) => {
      const isActive = index === 0 ? 'active' : '';
      html += `
        <div class="step-indicator ${isActive}" data-step="${index}" id="indicator-${index}">
          <div class="step-circle">${index + 1}</div>
          <span class="step-label">${step.title}</span>
        </div>
      `;
    });
    container.innerHTML = html;
  }
};

const Navigation = {
  init() {
    document.getElementById('btn-next')?.addEventListener('click', () => this.next());
    document.getElementById('btn-prev')?.addEventListener('click', () => this.prev());
    document.getElementById('btn-submit')?.addEventListener('click', () => SubmitHandler.submit());

    document.querySelectorAll('.step-indicator').forEach((indicator) => {
      indicator.addEventListener('click', () => {
        const targetStep = parseInt(indicator.dataset.step);
        if (targetStep < AppState.currentStep) {
          this.goTo(targetStep);
        }
      });
    });
  },

  next() {
    if (!Validation.validateStep(AppState.currentStep)) return;
    if (AppState.currentStep < AppState.totalSteps - 1) {
      this.goTo(AppState.currentStep + 1);
    }
  },

  prev() {
    if (AppState.currentStep > 0) {
      this.goTo(AppState.currentStep - 1);
    }
  },

  goTo(step) {
    // Esconder step atual
    const currentEl = document.getElementById(`step-${AppState.currentStep + 1}`);
    if (currentEl) currentEl.classList.add('hidden');

    // Marcar anterior como completed
    const prevIndicator = document.getElementById(`indicator-${AppState.currentStep}`);
    if (step > AppState.currentStep && prevIndicator) {
      prevIndicator.classList.remove('active');
      prevIndicator.classList.add('completed');
      const circle = prevIndicator.querySelector('.step-circle');
      if (circle) circle.textContent = '✓';
    }

    // Mostrar novo step
    AppState.currentStep = step;
    const newEl = document.getElementById(`step-${step + 1}`);
    if (newEl) {
      newEl.classList.remove('hidden');
      // Re-trigger animation
      newEl.style.animation = 'none';
      newEl.offsetHeight; // force reflow
      newEl.style.animation = '';
    }

    // Atualizar indicadores
    document.querySelectorAll('.step-indicator').forEach((ind, i) => {
      ind.classList.remove('active');
      if (i === step) ind.classList.add('active');
      if (i < step && !ind.classList.contains('completed')) {
        ind.classList.add('completed');
        const circle = ind.querySelector('.step-circle');
        if (circle) circle.textContent = '✓';
      }
    });

    // Atualizar barra de progresso
    const progress = ((step + 1) / AppState.totalSteps) * 100;
    const progressFill = document.getElementById('progress-fill');
    if (progressFill) progressFill.style.width = `${progress}%`;

    // Atualizar contador
    const counter = document.getElementById('step-counter');
    if (counter) counter.textContent = `${step + 1} / ${AppState.totalSteps}`;

    // Atualizar botões
    const btnPrev = document.getElementById('btn-prev');
    const btnNext = document.getElementById('btn-next');
    const btnSubmit = document.getElementById('btn-submit');

    if (btnPrev) btnPrev.disabled = step === 0;

    if (step === AppState.totalSteps - 1) {
      if (btnNext) btnNext.classList.add('hidden');
      if (btnSubmit) btnSubmit.classList.remove('hidden');
      btnSubmit.style.display = 'flex';
    } else {
      if (btnNext) btnNext.classList.remove('hidden');
      if (btnSubmit) {
        btnSubmit.classList.add('hidden');
        btnSubmit.style.display = 'none';
      }
    }

    // Scroll to top
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Inicializar componentes do step (assinaturas)
    if (step === 3) {
      setTimeout(() => SignatureManager.init(), 100);
    }

    // Atualizar datas das assinaturas
    this._updateSignatureDates();
  },

  _updateSignatureDates() {
    const now = new Date().toLocaleString('pt-BR');
    document.querySelectorAll('[id^="sig-date-"]').forEach((el) => {
      el.textContent = now;
    });
  }
};

const Validation = {
  validateStep(stepIndex) {
    const step = FORM_SCHEMA.steps[stepIndex];
    if (!step) return true;

    let isValid = true;

    step.fields.forEach((field) => {
      const valid = this._validateField(field);
      if (!valid) isValid = false;
    });

    if (!isValid) {
      Toast.show('⚠️ Preencha todos os campos obrigatórios.', 'warning');
      const firstError = document.querySelector(`#step-${stepIndex + 1} .has-error`);
      if (firstError) {
        firstError.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    return isValid;
  },

  _validateField(field) {
    if (!field.required) return true;

    switch (field.type) {
      case 'text':
      case 'number':
      case 'datetime-local':
      case 'select':
      case 'textarea': {
        const input = document.getElementById(`field-${field.name}`);
        const card = input?.closest('.field-card');
        if (!input || !input.value.trim()) {
          card?.classList.add('has-error');
          return false;
        }
        if (field.mask === 'placa') {
          const placaRegex = /^[A-Z]{3}-?\d[A-Z0-9]\d{2}$/i;
          if (!placaRegex.test(input.value.replace(/\s/g, ''))) {
            card?.classList.add('has-error');
            return false;
          }
        }
        card?.classList.remove('has-error');
        return true;
      }
      case 'photo': {
        const hasPhoto = !!AppState.photos[field.name];
        const card = document.getElementById(`photo-${field.name}`);
        if (!hasPhoto) {
          card?.classList.add('has-error');
          card.style.borderColor = '#ef4444';
          return false;
        }
        card?.classList.remove('has-error');
        card.style.borderColor = '';
        return true;
      }
      case 'signature': {
        const pad = AppState.signaturePads[field.name];
        const errorEl = document.getElementById(`sig-error-${field.name}`);
        const wrapper = document.getElementById(`sig-wrapper-${field.name}`);
        if (!pad || pad.isEmpty) {
          if (errorEl) errorEl.style.display = 'block';
          wrapper?.classList.add('has-error');
          return false;
        }
        if (errorEl) errorEl.style.display = 'none';
        wrapper?.classList.remove('has-error');
        return true;
      }
      case 'inspection':
        // Inspection items are not required by default
        return true;
      default:
        return true;
    }
  },

  clearErrors() {
    document.querySelectorAll('.has-error').forEach((el) => {
      el.classList.remove('has-error');
      el.style.borderColor = '';
    });
    document.querySelectorAll('.error-message').forEach((el) => {
      el.style.display = 'none';
    });
  }
};

// ============================================================
// 10. EVENT HANDLERS
// ============================================================
const EventHandlers = {
  init() {
    this._bindInputEvents();
    this._bindPhotoEvents();
    this._bindInspectionEvents();
    this._bindSignatureEvents();
    this._bindFuelGauge();
    this._bindPlacaMask();
    this._bindOnlineStatus();
    this._bindInstallPrompt();
    this._bindSyncButton();
    this._bindSuccessModal();
  },

  _bindInputEvents() {
    // Limpar erros ao digitar
    document.querySelectorAll('.field-input, .field-textarea, .field-select').forEach((input) => {
      input.addEventListener('input', () => {
        input.closest('.field-card')?.classList.remove('has-error');
      });
      input.addEventListener('change', () => {
        input.closest('.field-card')?.classList.remove('has-error');
      });
    });
  },

  _bindPhotoEvents() {
    // Captura de foto
    document.querySelectorAll('input[type="file"][data-field]').forEach((input) => {
      input.addEventListener('change', async (e) => {
        const field = input.dataset.field;
        const file = e.target.files[0];
        if (!file) return;

        try {
          Toast.show('📷 Processando imagem...', 'info', 1500);
          const compressed = await ImageProcessor.compress(file);
          AppState.photos[field] = compressed;

          // Mostrar preview
          const preview = document.getElementById(`preview-${field}`);
          const img = document.getElementById(`img-${field}`);
          const captureBtn = document.getElementById(`capture-btn-${field}`);

          if (img) img.src = compressed;
          if (preview) preview.classList.add('has-photo');
          if (captureBtn) captureBtn.style.display = 'none';

          // Limpar erro
          const card = document.getElementById(`photo-${field}`);
          card?.classList.remove('has-error');
          if (card) card.style.borderColor = '';

          Toast.show('✅ Foto capturada com sucesso!', 'success', 1500);
        } catch (error) {
          console.error('Erro ao processar imagem:', error);
          Toast.show('❌ Erro ao processar a imagem.', 'error');
        }
      });
    });

    // Botões de refazer/remover
    document.querySelectorAll('.photo-action-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const field = btn.dataset.field;
        const action = btn.dataset.action;

        if (action === 'remove') {
          delete AppState.photos[field];
          const preview = document.getElementById(`preview-${field}`);
          const captureBtn = document.getElementById(`capture-btn-${field}`);
          const fileInput = document.getElementById(`input-${field}`);
          const galleryInput = document.getElementById(`gallery-${field}`);

          if (preview) preview.classList.remove('has-photo');
          if (captureBtn) captureBtn.style.display = '';
          if (fileInput) fileInput.value = '';
          if (galleryInput) galleryInput.value = '';
        } else if (action === 'retake') {
          const fileInput = document.getElementById(`input-${field}`);
          if (fileInput) fileInput.click();
        } else if (action === 'gallery') {
          const galleryInput = document.getElementById(`gallery-${field}`);
          if (galleryInput) galleryInput.click();
        }
      });
    });
  },

  _bindInspectionEvents() {
    document.querySelectorAll('.inspection-card input[type="radio"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const card = radio.closest('.inspection-card');
        const fieldName = card?.dataset.field;
        const obsContainer = document.getElementById(`obs-${fieldName}`);

        // Atualizar visual do card
        card?.classList.remove('conforme', 'non-conforme');
        if (radio.value === 'Conforme') {
          card?.classList.add('conforme');
        } else if (radio.value === 'Não Conforme') {
          card?.classList.add('non-conforme');
        }

        // Mostrar/esconder campo de observação
        if (obsContainer) {
          if (radio.value === 'Não Conforme') {
            obsContainer.classList.add('visible');
          } else {
            obsContainer.classList.remove('visible');
          }
        }
      });
    });
  },

  _bindSignatureEvents() {
    document.querySelectorAll('.signature-clear-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const field = btn.dataset.field;
        const pad = AppState.signaturePads[field];
        if (pad) pad.clear();
      });
    });
  },

  _bindFuelGauge() {
    const select = document.getElementById('field-combustivel');
    const gauge = document.getElementById('fuel-gauge');
    if (!select || !gauge) return;

    select.addEventListener('change', () => {
      const levels = { 'Reserva': 1, '1/4': 1, '1/2': 2, '3/4': 3, 'Cheio': 4 };
      const level = levels[select.value] || 0;
      const segments = gauge.querySelectorAll('.fuel-segment');

      segments.forEach((seg, i) => {
        seg.classList.remove('filled', 'low', 'mid', 'high');
        if (i < level) {
          seg.classList.add('filled');
          if (level <= 1) seg.classList.add('low');
          else if (level <= 2) seg.classList.add('mid');
          else seg.classList.add('high');
        }
      });
    });
  },

  _bindPlacaMask() {
    const placaInput = document.getElementById('field-placa');
    if (!placaInput) return;

    placaInput.addEventListener('input', (e) => {
      let val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');

      // Formato antigo: ABC-1234 ou novo: ABC1D23
      if (val.length > 3) {
        val = val.substring(0, 3) + '-' + val.substring(3);
      }
      if (val.length > 8) {
        val = val.substring(0, 8);
      }

      e.target.value = val;
    });
  },

  _bindOnlineStatus() {
    const updateStatus = () => {
      AppState.isOnline = navigator.onLine;
      const indicator = document.getElementById('online-indicator');
      const banner = document.getElementById('sync-banner');

      if (AppState.isOnline) {
        indicator?.classList.remove('offline');
        indicator?.classList.add('online');
        indicator.title = 'Online';

        if (AppState.pendingCount === 0) {
          banner?.classList.add('hidden');
        } else {
          this._showSyncBanner();
        }

        // Tentar sincronizar pendentes
        SyncManager.syncPending();
      } else {
        indicator?.classList.remove('online');
        indicator?.classList.add('offline');
        indicator.title = 'Offline';
        banner?.classList.remove('hidden');
        document.getElementById('sync-message').textContent = 'Sem conexão — dados serão salvos localmente';
        document.getElementById('btn-sync-now')?.classList.add('hidden');
      }
    };

    window.addEventListener('online', updateStatus);
    window.addEventListener('offline', updateStatus);
    updateStatus();
  },

  _showSyncBanner() {
    const banner = document.getElementById('sync-banner');
    const message = document.getElementById('sync-message');
    const count = document.getElementById('sync-count');
    const syncBtn = document.getElementById('btn-sync-now');
    const clearBtn = document.getElementById('btn-clear-pending');

    banner?.classList.remove('hidden');
    if (message) message.textContent = 'Existem checklists pendentes de envio';
    if (count) {
      count.textContent = `${AppState.pendingCount} pendente(s)`;
      count.classList.remove('hidden');
    }
    if (AppState.isOnline) {
      syncBtn?.classList.remove('hidden');
    }
    clearBtn?.classList.remove('hidden');
  },

  _bindInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      AppState.deferredInstallPrompt = e;
      const btn = document.getElementById('btn-install');
      if (btn) btn.classList.remove('hidden');
    });

    document.getElementById('btn-install')?.addEventListener('click', async () => {
      if (!AppState.deferredInstallPrompt) return;
      AppState.deferredInstallPrompt.prompt();
      const result = await AppState.deferredInstallPrompt.userChoice;
      if (result.outcome === 'accepted') {
        Toast.show('✅ App instalado com sucesso!', 'success');
      }
      AppState.deferredInstallPrompt = null;
      document.getElementById('btn-install')?.classList.add('hidden');
    });

    window.addEventListener('appinstalled', () => {
      document.getElementById('btn-install')?.classList.add('hidden');
      AppState.deferredInstallPrompt = null;
    });
  },

  _bindSyncButton() {
    document.getElementById('btn-sync-now')?.addEventListener('click', () => {
      SyncManager.syncPending();
    });

    document.getElementById('btn-clear-pending')?.addEventListener('click', async () => {
      if (!confirm('Deseja realmente excluir todos os checklists pendentes?')) return;
      try {
        await DB.clear();
        AppState.pendingCount = 0;
        SyncManager._updateBanner();
        Toast.show('🗑️ Checklists pendentes excluídos.', 'info');
      } catch (err) {
        console.error('[DB] Erro ao limpar pendentes:', err);
        Toast.show('❌ Erro ao excluir pendentes.', 'error');
      }
    });
  },

  _bindSuccessModal() {
    document.getElementById('btn-download-pdf')?.addEventListener('click', () => {
      if (AppState.lastPdfBlob) {
        const url = URL.createObjectURL(AppState.lastPdfBlob);
        const a = document.createElement('a');
        a.href = url;
        const placa = AppState.formData.placa || 'veiculo';
        a.download = `Checklist-${placa}-${new Date().toISOString().slice(0, 10)}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
      }
    });

    document.getElementById('btn-new-checklist')?.addEventListener('click', () => {
      document.getElementById('success-modal')?.classList.add('hidden');
      App.reset();
    });
  }
};

// ============================================================
// 11. SIGNATURE MANAGER
// ============================================================
const SignatureManager = {
  init() {
    FORM_SCHEMA.steps.forEach((step) => {
      step.fields.forEach((field) => {
        if (field.type === 'signature') {
          const canvas = document.getElementById(`canvas-${field.name}`);
          if (canvas && !AppState.signaturePads[field.name]) {
            AppState.signaturePads[field.name] = new SignaturePad(canvas, {
              onChange: () => AutoSave.save()
            });
          }
        }
      });
    });
  }
};

// ============================================================
// 12. AUTO-SAVE (localStorage rascunho)
// ============================================================
const AutoSave = {
  startInterval() {
    if (AppState.autosaveTimer) clearInterval(AppState.autosaveTimer);
    AppState.autosaveTimer = setInterval(() => this.save(), CONFIG.AUTOSAVE_INTERVAL_MS);
  },

  save() {
    try {
      const data = DataCollector.collectFormData();
      const draft = {
        formData: data,
        photos: AppState.photos,
        currentStep: AppState.currentStep,
        savedAt: new Date().toISOString()
      };
      localStorage.setItem(CONFIG.AUTOSAVE_KEY, JSON.stringify(draft));
    } catch (e) {
      console.warn('[AutoSave] Falha ao salvar rascunho:', e);
    }
  },

  restore() {
    try {
      const saved = localStorage.getItem(CONFIG.AUTOSAVE_KEY);
      if (!saved) return false;

      const draft = JSON.parse(saved);
      if (!draft.formData) return false;

      // Restaurar campos de texto
      Object.entries(draft.formData).forEach(([key, value]) => {
        const input = document.getElementById(`field-${key}`);
        if (input) {
          input.value = value;
          // Disparar evento change para atualizar UI
          input.dispatchEvent(new Event('change'));
        }

        // Restaurar radio buttons (inspeção)
        const radio = document.querySelector(`input[name="${key}"][value="${value}"]`);
        if (radio) {
          radio.checked = true;
          radio.dispatchEvent(new Event('change'));
        }
      });

      // Restaurar fotos
      if (draft.photos) {
        AppState.photos = draft.photos;
        Object.entries(draft.photos).forEach(([field, dataUrl]) => {
          const preview = document.getElementById(`preview-${field}`);
          const img = document.getElementById(`img-${field}`);
          const captureBtn = document.getElementById(`capture-btn-${field}`);

          if (img) img.src = dataUrl;
          if (preview) preview.classList.add('has-photo');
          if (captureBtn) captureBtn.style.display = 'none';
        });
      }

      Toast.show('📝 Rascunho restaurado!', 'info', 2500);
      return true;
    } catch (e) {
      console.warn('[AutoSave] Falha ao restaurar rascunho:', e);
      return false;
    }
  },

  clear() {
    localStorage.removeItem(CONFIG.AUTOSAVE_KEY);
  }
};

// ============================================================
// 13. DATA COLLECTOR — Coleta dados do formulário
// ============================================================
const DataCollector = {
  collectFormData() {
    const data = {
      dataHora: new Date().toISOString()
    };

    FORM_SCHEMA.steps.forEach((step) => {
      step.fields.forEach((field) => {
        switch (field.type) {
          case 'text':
          case 'number':
          case 'datetime-local':
          case 'select':
          case 'textarea': {
            const input = document.getElementById(`field-${field.name}`);
            if (input) data[field.name] = input.value;
            break;
          }
          case 'inspection': {
            const radio = document.querySelector(`input[name="${field.name}"]:checked`);
            data[field.name] = radio ? radio.value : '';
            const obsInput = document.getElementById(`field-${field.name}_obs`);
            if (obsInput) data[field.name + '_obs'] = obsInput.value;
            break;
          }
          case 'photo':
          case 'signature':
            // handled separately
            break;
        }
      });
    });

    return data;
  },

  collectAll() {
    const formData = this.collectFormData();

    // Coletar assinaturas
    Object.entries(AppState.signaturePads).forEach(([name, pad]) => {
      AppState.signatures[name] = pad.toDataURL();
    });

    return {
      dados: formData,
      photos: { ...AppState.photos },
      signatures: { ...AppState.signatures }
    };
  }
};

// ============================================================
// 14. PDF GENERATOR (jsPDF + autoTable)
// ============================================================
const PDFGenerator = {
  async generate(collectedData) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF('p', 'mm', 'a4');
    const pageW = 210;
    const marginL = 15;
    const marginR = 15;
    const contentW = pageW - marginL - marginR;
    let y = 15;

    // ---- CABEÇALHO ----
    doc.setFillColor(30, 58, 95);
    doc.rect(0, 0, pageW, 38, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFontSize(18);
    doc.setFont('helvetica', 'bold');
    doc.text('Checklist do Veículo', pageW / 2, 16, { align: 'center' });

    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.text('Relatório gerado automaticamente pelo sistema de frota', pageW / 2, 24, { align: 'center' });

    const submissionDate = collectedData.dados.dataHora
      ? new Date(collectedData.dados.dataHora).toLocaleString('pt-BR')
      : new Date().toLocaleString('pt-BR');
    doc.setFontSize(9);
    doc.text(`Data/Hora de Submissão: ${submissionDate}`, pageW / 2, 32, { align: 'center' });

    y = 45;

    // ---- SEÇÃO: IDENTIFICAÇÃO ----
    doc.setTextColor(30, 58, 95);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'bold');
    doc.text('1. Identificação do Veículo', marginL, y);
    y += 3;

    const identFields = [
      ['Condutor', collectedData.dados.condutor],
      ['Conferente', collectedData.dados.conferente],
      ['Placa', (collectedData.dados.placa || '').toUpperCase()],
      ['Modelo', collectedData.dados.modelo],
      ['KM Atual', collectedData.dados.kmAtual],
      ['Combustível', collectedData.dados.combustivel],
      ['Data/Hora', submissionDate]
    ].filter(([, v]) => v);

    doc.autoTable({
      startY: y,
      head: [['Campo', 'Valor']],
      body: identFields,
      margin: { left: marginL, right: marginR },
      headStyles: {
        fillColor: [30, 58, 95],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 9
      },
      bodyStyles: { fontSize: 9, textColor: [31, 41, 55] },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 45 },
        1: { cellWidth: 'auto' }
      },
      theme: 'grid'
    });

    y = doc.lastAutoTable.finalY + 10;

    // ---- SEÇÃO: INSPEÇÃO ----
    if (y > 260) { doc.addPage(); y = 15; }

    doc.setTextColor(30, 58, 95);
    doc.setFontSize(13);
    doc.setFont('helvetica', 'bold');
    doc.text('2. Inspeção do Veículo', marginL, y);
    y += 3;

    const inspectionStep = FORM_SCHEMA.steps.find(s => s.id === 'inspecao');
    const inspectionRows = [];

    if (inspectionStep) {
      inspectionStep.fields.forEach((field) => {
        const status = collectedData.dados[field.name] || '-';
        const obs = collectedData.dados[field.name + '_obs'] || '';
        const row = [field.label, status];
        if (obs) row.push(obs);
        else row.push('-');
        inspectionRows.push(row);
      });
    }

    doc.autoTable({
      startY: y,
      head: [['Item', 'Status', 'Observação']],
      body: inspectionRows,
      margin: { left: marginL, right: marginR },
      headStyles: {
        fillColor: [30, 58, 95],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 9
      },
      bodyStyles: { fontSize: 8.5, textColor: [31, 41, 55] },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 50 },
        1: { cellWidth: 30, halign: 'center' },
        2: { cellWidth: 'auto' }
      },
      theme: 'grid',
      didParseCell: function (data) {
        // Destaque para "Não Conforme"
        if (data.section === 'body' && data.column.index === 1) {
          if (data.cell.raw === 'Não Conforme') {
            data.cell.styles.textColor = [220, 38, 38];
            data.cell.styles.fontStyle = 'bold';
          } else if (data.cell.raw === 'Conforme') {
            data.cell.styles.textColor = [22, 101, 52];
          }
        }
      }
    });

    y = doc.lastAutoTable.finalY + 10;

    // ---- SEÇÃO: OBSERVAÇÕES GERAIS ----
    if (collectedData.dados.observacoes) {
      if (y > 260) { doc.addPage(); y = 15; }
      doc.setTextColor(30, 58, 95);
      doc.setFontSize(13);
      doc.setFont('helvetica', 'bold');
      doc.text('3. Observações Gerais', marginL, y);
      y += 7;

      doc.setTextColor(31, 41, 55);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'normal');
      const obsLines = doc.splitTextToSize(collectedData.dados.observacoes, contentW);
      doc.text(obsLines, marginL, y);
      y += obsLines.length * 5 + 8;
    }

    // ---- SEÇÃO: EVIDÊNCIAS FOTOGRÁFICAS ----
    if (Object.keys(collectedData.photos).length > 0) {
      if (y > 200) { doc.addPage(); y = 15; }

      doc.setTextColor(30, 58, 95);
      doc.setFontSize(13);
      doc.setFont('helvetica', 'bold');
      const photoSectionNum = collectedData.dados.observacoes ? '4' : '3';
      doc.text(`${photoSectionNum}. Evidências Fotográficas`, marginL, y);
      y += 8;

      const photoStep = FORM_SCHEMA.steps.find(s => s.id === 'evidencias');
      const photoFields = photoStep ? photoStep.fields : [];

      for (const field of photoFields) {
        const dataUrl = collectedData.photos[field.name];
        if (!dataUrl) continue;

        // Verificar se precisa nova página
        if (y > 200) { doc.addPage(); y = 15; }

        // Título da foto
        doc.setTextColor(55, 65, 81);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text(field.label, marginL, y);
        y += 4;

        try {
          // Calcular dimensões preservando proporção
          const imgDims = await this._getImageDimensions(dataUrl);
          const maxW = contentW * 0.8;
          const maxH = 70;
          const ratio = Math.min(maxW / imgDims.width, maxH / imgDims.height);
          const imgW = imgDims.width * ratio;
          const imgH = imgDims.height * ratio;
          const imgX = marginL + (contentW - imgW) / 2;

          doc.addImage(dataUrl, 'JPEG', imgX, y, imgW, imgH);
          y += imgH + 8;
        } catch (err) {
          console.warn('Erro ao adicionar foto ao PDF:', err);
          y += 5;
        }
      }
    }

    // ---- SEÇÃO: ASSINATURAS ----
    const hasSigs = Object.values(collectedData.signatures).some(s => s);
    if (hasSigs) {
      if (y > 200) { doc.addPage(); y = 15; }

      doc.setTextColor(30, 58, 95);
      doc.setFontSize(13);
      doc.setFont('helvetica', 'bold');
      const sigSectionNum = collectedData.dados.observacoes
        ? (Object.keys(collectedData.photos).length > 0 ? '5' : '4')
        : (Object.keys(collectedData.photos).length > 0 ? '4' : '3');
      doc.text(`${sigSectionNum}. Assinaturas Digitais`, marginL, y);
      y += 8;

      const sigWidth = contentW / 2 - 5;
      const sigHeight = 30;
      let sigX = marginL;

      const sigLabels = {
        assinaturaConferente: 'Conferente',
        assinaturaCondutor: 'Condutor'
      };

      Object.entries(collectedData.signatures).forEach(([name, dataUrl]) => {
        if (!dataUrl) return;

        // Label
        doc.setTextColor(55, 65, 81);
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text(sigLabels[name] || name, sigX, y);

        // Borda
        doc.setDrawColor(209, 213, 219);
        doc.rect(sigX, y + 2, sigWidth, sigHeight);

        // Imagem da assinatura
        try {
          doc.addImage(dataUrl, 'PNG', sigX + 2, y + 3, sigWidth - 4, sigHeight - 4);
        } catch (err) {
          console.warn('Erro ao adicionar assinatura ao PDF:', err);
        }

        // Data
        doc.setFontSize(7);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(107, 114, 128);
        doc.text(`Data: ${submissionDate}`, sigX, y + sigHeight + 6);

        sigX += sigWidth + 10;
      });

      y += sigHeight + 15;
    }

    // ---- RODAPÉ ----
    const pageCount = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i);
      doc.setFontSize(7);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(156, 163, 175);
      doc.text(
        `Gerado pelo Sistema de Checklist de Frota | ${new Date().toLocaleString('pt-BR')} | Página ${i} de ${pageCount}`,
        pageW / 2, 290,
        { align: 'center' }
      );
      // Linha decorativa
      doc.setDrawColor(30, 58, 95);
      doc.setLineWidth(0.5);
      doc.line(marginL, 286, pageW - marginR, 286);
    }

    return doc;
  },

  _getImageDimensions(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.width, height: img.height });
      img.onerror = () => resolve({ width: 300, height: 200 });
      img.src = dataUrl;
    });
  }
};

const LocalServer = {
  buildFileName(dados) {
    const placa = (dados?.placa || 'SEM-PLACA').toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const d = dados?.dataHora ? new Date(dados.dataHora) : new Date();
    const yyyy = d.getFullYear();
    const MM = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const HH = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `Checklist - ${placa} - ${yyyy}-${MM}-${dd}_${HH}-${mm}.pdf`;
  },

  async savePdf(dados, pdfBase64) {
    if (!CONFIG.SAVE_LOCAL_PDF) return false;
    try {
      const response = await fetch(CONFIG.LOCAL_SAVE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: this.buildFileName(dados),
          pdfBase64: pdfBase64
        })
      });
      if (!response.ok) return false;
      const result = await response.json();
      return result.success === true;
    } catch (error) {
      console.warn('[LocalServer] Não foi possível salvar localmente:', error);
      return false;
    }
  }
};

// ============================================================
// 15. SUBMIT HANDLER
// ============================================================
const SubmitHandler = {
  async submit() {
    // Validar última etapa
    if (!Validation.validateStep(AppState.currentStep)) return;

    UI.showLoading('Gerando relatório PDF...');

    try {
      // Coletar todos os dados
      const collectedData = DataCollector.collectAll();
      AppState.formData = collectedData.dados;

      // Gerar PDF
      UI.updateLoading('Gerando relatório PDF...');
      const pdfDoc = await PDFGenerator.generate(collectedData);
      const pdfBlob = pdfDoc.output('blob');
      AppState.lastPdfBlob = pdfBlob;

      // Converter PDF para base64
      const pdfBase64 = await this._blobToBase64(pdfBlob);
      AppState.lastPdfBase64 = pdfBase64;

      // Preparar payload
      const payload = {
        dados: collectedData.dados,
        pdfBase64: pdfBase64
      };

      // Salvar na pasta local (C:\PDF_CHECKLIST via server.ps1)
      let savedLocally = false;
      if (CONFIG.SAVE_LOCAL_PDF) {
        UI.updateLoading('Salvando PDF em C:\\PDF_CHECKLIST...');
        savedLocally = await LocalServer.savePdf(collectedData.dados, pdfBase64);
      }

      // Enviar para Google Apps Script se configurado
      let sentRemote = false;
      if (AppState.isOnline && CONFIG.APPS_SCRIPT_URL) {
        UI.updateLoading('Enviando para o servidor...');
        sentRemote = await SyncManager.send(payload);
      }

      if (sentRemote || (!CONFIG.APPS_SCRIPT_URL && savedLocally)) {
        AutoSave.clear();
        UI.hideLoading();
        UI.showSuccess();
        if (savedLocally && !sentRemote) {
          Toast.show('✅ PDF salvo em C:\\PDF_CHECKLIST!', 'success');
        } else {
          Toast.show('✅ Checklist enviado com sucesso!', 'success');
        }
        return;
      }

      // Fallback: salvar offline no IndexedDB
      UI.updateLoading('Salvando localmente...');
      await DB.save(payload);
      AppState.pendingCount = await DB.count();
      AutoSave.clear();

      UI.hideLoading();
      UI.showSuccess();
      Toast.show('📱 Checklist salvo na fila local. Será enviado quando houver conexão.', 'warning', 4000);
      EventHandlers._showSyncBanner();

    } catch (error) {
      console.error('Erro no envio:', error);
      UI.hideLoading();
      Toast.show('❌ Erro ao processar o checklist. Tente novamente.', 'error');
    }
  },

  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64 = reader.result.split(',')[1];
        resolve(base64);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
};

// ============================================================
// 16. SYNC MANAGER
// ============================================================
const SyncManager = {
  async send(payload) {
    if (!CONFIG.APPS_SCRIPT_URL) return false;

    try {
      const response = await fetch(CONFIG.APPS_SCRIPT_URL, {
        method: 'POST',
        body: JSON.stringify(payload),
        redirect: 'follow'
      });

      if (!response.ok) {
        console.warn('[Sync] Resposta não-ok:', response.status);
        return false;
      }

      const result = await response.json();
      return result.success === true;

    } catch (error) {
      console.error('[Sync] Erro de rede:', error);
      return false;
    }
  },

  async syncPending() {
    if (!AppState.isOnline) return;
    if (!CONFIG.APPS_SCRIPT_URL && !CONFIG.SAVE_LOCAL_PDF) return;

    try {
      const pending = await DB.getAll();
      if (pending.length === 0) {
        AppState.pendingCount = 0;
        this._updateBanner();
        return;
      }

      Toast.show(`🔄 Sincronizando ${pending.length} checklist(s)...`, 'info', 2000);

      let synced = 0;
      for (const item of pending) {
        let success = false;
        if (CONFIG.APPS_SCRIPT_URL) {
          success = await this.send({
            dados: item.dados,
            pdfBase64: item.pdfBase64
          });
        } else if (CONFIG.SAVE_LOCAL_PDF) {
          success = await LocalServer.savePdf(item.dados, item.pdfBase64);
        }

        if (success) {
          await DB.delete(item.id);
          synced++;
        }
      }

      AppState.pendingCount = await DB.count();
      this._updateBanner();

      if (synced > 0) {
        Toast.show(`✅ ${synced} checklist(s) sincronizado(s)!`, 'success');
      }

      if (AppState.pendingCount > 0) {
        Toast.show(`⚠️ ${AppState.pendingCount} pendente(s) não sincronizado(s).`, 'warning');
      }

    } catch (error) {
      console.error('[Sync] Erro ao sincronizar pendentes:', error);
    }
  },

  _updateBanner() {
    const banner = document.getElementById('sync-banner');
    const countEl = document.getElementById('sync-count');
    const clearBtn = document.getElementById('btn-clear-pending');

    if (AppState.pendingCount === 0) {
      banner?.classList.add('hidden');
      clearBtn?.classList.add('hidden');
    } else {
      banner?.classList.remove('hidden');
      clearBtn?.classList.remove('hidden');
      if (countEl) {
        countEl.textContent = `${AppState.pendingCount} pendente(s)`;
        countEl.classList.remove('hidden');
      }
    }
  },

  startAutoSync() {
    if (AppState.syncTimer) clearInterval(AppState.syncTimer);
    AppState.syncTimer = setInterval(() => {
      if (AppState.isOnline && AppState.pendingCount > 0) {
        this.syncPending();
      }
    }, CONFIG.SYNC_RETRY_MS);
  }
};

// ============================================================
// 17. TOAST NOTIFICATIONS
// ============================================================
const Toast = {
  show(message, type = 'info', duration = 3500) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `<span>${message}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('removing');
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }
};

// ============================================================
// 18. UI HELPERS
// ============================================================
const UI = {
  showLoading(message) {
    const overlay = document.getElementById('loading-overlay');
    const msg = document.getElementById('loading-message');
    if (msg) msg.textContent = message || 'Processando...';
    overlay?.classList.remove('hidden');
  },

  updateLoading(message) {
    const msg = document.getElementById('loading-message');
    if (msg) msg.textContent = message;
  },

  hideLoading() {
    document.getElementById('loading-overlay')?.classList.add('hidden');
  },

  showSuccess() {
    document.getElementById('success-modal')?.classList.remove('hidden');
  },

  hideSuccess() {
    document.getElementById('success-modal')?.classList.add('hidden');
  }
};

// ============================================================
// 19. APP — Inicialização e Reset
// ============================================================
const App = {
  async init() {
    console.log('[App] Inicializando Checklist de Veículos da Frota...');

    // Registrar Service Worker
    this._registerSW();

    // Abrir IndexedDB
    await DB.open();
    AppState.pendingCount = await DB.count();

    // Renderizar formulário
    FormRenderer.render();

    // Inicializar event handlers
    EventHandlers.init();

    // Inicializar navegação
    Navigation.init();

    // Restaurar rascunho
    AutoSave.restore();

    // Iniciar auto-save
    AutoSave.startInterval();

    // Iniciar auto-sync
    SyncManager.startAutoSync();

    // Verificar pendentes
    if (AppState.pendingCount > 0) {
      EventHandlers._showSyncBanner();
    }

    // Escutar mensagens do SW
    if (navigator.serviceWorker) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'SYNC_REQUESTED') {
          SyncManager.syncPending();
        }
      });
    }

    console.log('[App] Inicialização concluída.');
  },

  reset() {
    // Limpar estado
    AppState.formData = {};
    AppState.photos = {};
    AppState.signatures = {};
    AppState.signaturePads = {};
    AppState.lastPdfBlob = null;
    AppState.lastPdfBase64 = null;

    // Limpar localStorage
    AutoSave.clear();
    Validation.clearErrors();

    // Re-renderizar
    FormRenderer.render();
    EventHandlers.init();
    Navigation.init();

    // Voltar ao step 1
    Navigation.goTo(0);

    Toast.show('📝 Formulário limpo. Pronto para novo checklist!', 'info');
  },

  _registerSW() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js')
        .then((reg) => {
          console.log('[SW] Registrado:', reg.scope);

          // Verificar atualização
          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (newWorker) {
              newWorker.addEventListener('statechange', () => {
                if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                  Toast.show('🔄 Nova versão disponível! Recarregue a página.', 'info', 6000);
                }
              });
            }
          });
        })
        .catch((err) => console.warn('[SW] Falha no registro:', err));
    }
  }
};

document.addEventListener('DOMContentLoaded', () => App.init());

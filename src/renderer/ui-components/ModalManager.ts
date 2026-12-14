import { state } from '../state.js';
import { $, escapeHtml, truncate, getVarById, showToast, showLoading, isPathLike, handleCopyFeedback, splitVarName, isProtected, getMaskedValue, SENSITIVE_KEYWORDS } from '../utils.js';
import { EnvVar } from '../types.js';
import { actionService } from '../services/ActionService.js';
import { groupingService } from '../services/GroupingService.js';
import { ExportDropdown } from './ExportDropdown.js';

export class ModalManager {
    // Edit Modal elements
    private modalOverlay = $('modal-overlay');
    private modalTitle = $('modal-title');
    private varNameInput = $('var-name-input') as HTMLInputElement;
    private varValueInput = $('var-value-input') as HTMLTextAreaElement;
    private varProtectedInput = $('var-protected-input') as HTMLInputElement;
    private modalSaveBtn = $('modal-save');
    private optimizeOverlay = $('optimize-overlay');

    // Confirm Modal
    private confirmOverlay = $('confirm-overlay');
    private confirmMessage = $('confirm-message');
    private confirmActionBtn = $('confirm-action');

    // Group Modal
    private groupModalOverlay = $('group-modal-overlay');
    private groupNameInput = $('group-name-input') as HTMLInputElement;

    // History state
    private historyData: any[] = [];
    private historySearch: string = '';
    private historyOpFilter: string = '';
    private historySortBy: string = 'timestamp';
    private historySortOrder: 'asc' | 'desc' = 'desc';
    private historySelectedIds = new Set<string>();
    private historyRevealedIds = new Set<string>();
    private osVarsSelectedKeys = new Set<string>();
    private osVarsData: Record<string, string> = {};
    private currentConfirmResolve: ((val: boolean) => void) | null = null;

    constructor() {
        this.setupListeners();
    }

    private setupListeners() {
        // Initialize draggables for all modals
        this.initializeDraggables();

        $('modal-close').onclick = () => this.closeEditModal();
        $('modal-cancel').onclick = () => this.closeEditModal();
        $('modal-save').onclick = () => this.handleEditSave();

        $('confirm-cancel').onclick = () => this.closeConfirmModal();

        $('group-modal-close').onclick = () => this.closeGroupModal();
        $('group-modal-cancel').onclick = () => this.closeGroupModal();
        $('group-modal-save').onclick = () => this.handleGroupSave();

        $('optimize-close').onclick = () => this.closeOptimizeModal();
        $('optimize-cancel').onclick = () => this.closeOptimizeModal();
        $('optimize-apply').onclick = () => this.handleOptimizeApply();

        $('history-close').onclick = () => $('history-overlay').classList.remove('active');
        $('history-cancel').onclick = () => $('history-overlay').classList.remove('active');

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                const active = document.activeElement as HTMLElement | null;
                if (active && active.tagName === 'BUTTON') return;

                // Determine which modal is active and confirm
                if (this.confirmOverlay.classList.contains('active')) {
                    this.confirmActionBtn.click();
                } else if (this.modalOverlay.classList.contains('active')) {
                    // Check if we're in the value textarea where Enter means newline
                    if (active !== this.varValueInput) {
                        this.handleEditSave();
                    }
                } else if (this.groupModalOverlay.classList.contains('active')) {
                    this.handleGroupSave();
                } else if (this.optimizeOverlay.classList.contains('active')) {
                    $('optimize-apply').click();
                }
            } else if (e.key === 'Escape') {
                // Global escape to close topmost active modal
                if (this.confirmOverlay.classList.contains('active')) this.closeConfirmModal();
                else if ($('import-help-overlay')?.classList.contains('active')) $('import-help-overlay').classList.remove('active');
                else if ($('import-review-modal-overlay')?.classList.contains('active')) $('import-review-modal-overlay').classList.remove('active');
                else if ($('import-modal-overlay')?.classList.contains('active')) $('import-modal-overlay').classList.remove('active');
                else if ($('script-export-overlay')?.classList.contains('active')) $('script-export-overlay').classList.remove('active');
                else if ($('view-value-overlay')?.classList.contains('active')) $('view-value-overlay').classList.remove('active');
                else if (this.modalOverlay.classList.contains('active')) this.closeEditModal();
                else if (this.groupModalOverlay.classList.contains('active')) this.closeGroupModal();
                else if (this.optimizeOverlay.classList.contains('active')) this.closeOptimizeModal();
                else if ($('history-overlay').classList.contains('active')) $('history-overlay').classList.remove('active');
                else if ($('os-vars-overlay').classList.contains('active')) $('os-vars-overlay').classList.remove('active');
                else if ($('about-overlay')?.classList.contains('active')) $('about-overlay').classList.remove('active');
            }
        });

        // OS Variables Export Dropdown Component
        new ExportDropdown('os-vars-export-dropdown-container', {
            id: 'export-os',
            buttonClass: 'btn-secondary btn-sm',
            includeMask: true,
            onExport: (format: string, isMasked: boolean, stripPrefix: boolean) => this.handleOsExport(format, isMasked, stripPrefix)
        });

        const osCheckAll = $('os-vars-check-all') as HTMLInputElement;
        if (osCheckAll) {
            osCheckAll.onchange = () => {
                const checks = document.querySelectorAll('.os-var-check') as NodeListOf<HTMLInputElement>;
                checks.forEach(c => {
                    c.checked = osCheckAll.checked;
                    const key = c.dataset.key!;
                    if (osCheckAll.checked) this.osVarsSelectedKeys.add(key);
                    else this.osVarsSelectedKeys.delete(key);
                });
                this.updateOsVarsSelectionStats();
            };
        }

        // Global exposing for dynamically rendered buttons
        (window as any).modalManager = this;
    }

    openEditModal(v?: EnvVar, prefillName?: string) {
        state.editingVar = v || null;
        this.modalTitle.textContent = v ? 'Edit Variable' : 'Create Variable';
        this.modalSaveBtn.textContent = v ? 'Save Changes' : 'Create';

        const initialName = v ? v.name : (prefillName || '');
        const autoSensitive = !v && SENSITIVE_KEYWORDS.some(k => initialName.toUpperCase().includes(k));
        const isProtectedVar = v ? isProtected(v.name) : autoSensitive;

        // Always reset UI state first — prevents bleed from previous open
        this.varValueInput.style.display = 'block';
        this.varValueInput.readOnly = false;
        this.varValueInput.style.opacity = '1';

        const multiContainer = $('modal-multi-value-container');
        if (multiContainer) {
            multiContainer.style.display = 'none';
            multiContainer.innerHTML = '';
            multiContainer.style.opacity = '1';
            multiContainer.style.pointerEvents = 'auto';
        }

        const maskReset = document.getElementById('var-value-mask') as HTMLElement;
        const revealReset = document.getElementById('btn-modal-reveal') as HTMLElement;
        if (maskReset) maskReset.style.display = 'none';
        if (revealReset) revealReset.style.display = 'none';

        let displayValue = v ? v.value : '';
        const isMulti = displayValue.includes(';') && isPathLike(displayValue);

        this.varNameInput.value = initialName;
        this.varValueInput.value = displayValue;
        this.varProtectedInput.checked = isProtectedVar;
        this.varNameInput.disabled = false; // Allow rename

        if (isMulti && multiContainer) {
            this.varValueInput.style.display = 'none';
            multiContainer.style.display = 'flex';

            const parts = displayValue.split(';').map(p => p.trim()).filter(p => !!p);
            parts.forEach((p) => {
                const row = document.createElement('div');
                row.className = 'multi-value-row';
                row.style.display = 'flex';
                row.style.gap = '8px';
                row.innerHTML = `
                    <input type="text" class="form-input multi-val-field" value="${escapeHtml(p)}" style="flex:1;" />
                    <button class="btn-icon btn-remove" title="Remove" style="color:var(--error-color);"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
                `;
                row.querySelector('.btn-remove')?.addEventListener('click', () => {
                    row.remove();
                    if (multiContainer.querySelectorAll('.multi-value-row').length === 0) {
                        multiContainer.style.display = 'none';
                        this.varValueInput.style.display = 'block';
                        this.varValueInput.value = '';
                    }
                });
                multiContainer.appendChild(row);
            });

            // Add "Add Path" button
            const addBtn = document.createElement('button');
            addBtn.className = 'btn btn-secondary btn-sm';
            addBtn.style.marginTop = '8px';
            addBtn.innerHTML = '+ Add Path';
            addBtn.onclick = () => {
                const row = document.createElement('div');
                row.className = 'multi-value-row';
                row.style.display = 'flex';
                row.style.gap = '8px';
                row.innerHTML = `
                    <input type="text" class="form-input multi-val-field" placeholder="Enter path..." style="flex:1;" />
                    <button class="btn-icon btn-remove" title="Remove" style="color:var(--error-color);"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
                `;
                row.querySelector('.btn-remove')?.addEventListener('click', () => {
                    row.remove();
                    if (multiContainer.querySelectorAll('.multi-value-row').length === 0) {
                        multiContainer.style.display = 'none';
                        this.varValueInput.style.display = 'block';
                        this.varValueInput.value = '';
                    }
                });
                multiContainer.insertBefore(row, addBtn);
                (row.querySelector('input') as HTMLInputElement).focus();
            };
            multiContainer.appendChild(addBtn);
        }

        // Show/hide the value mask for protected vars (only mask when editing existing value)
        let revealed = !v;
        let userToggledProtect = false;
        const applyMask = () => {
            const currentlyProtected = this.varProtectedInput.checked;
            const masked = !!v && currentlyProtected && !revealed;
            const m = document.getElementById('var-value-mask') as HTMLElement;
            const rb = document.getElementById('btn-modal-reveal') as HTMLElement;
            if (m) m.style.display = masked ? 'flex' : 'none';
            if (rb) rb.style.display = (!!v && currentlyProtected) ? 'block' : 'none';

            this.varValueInput.readOnly = masked;
            this.varValueInput.style.opacity = masked ? '0' : '1';
            if (multiContainer) multiContainer.style.opacity = masked ? '0.3' : '1';
            if (multiContainer) multiContainer.style.pointerEvents = masked ? 'none' : 'auto';
        };
        applyMask();

        const toggleReveal = () => { revealed = !revealed; applyMask(); };

        // Wire mask click and reveal button — use onXxx to avoid stacking listeners
        const liveMask = document.getElementById('var-value-mask') as HTMLElement;
        const liveReveal = document.getElementById('btn-modal-reveal') as HTMLElement;
        if (liveMask) {
            liveMask.onclick = (e) => { e.stopPropagation(); toggleReveal(); };
            liveMask.title = 'Click to reveal value and unlock editing';
        }
        if (liveReveal) {
            liveReveal.onclick = (e) => { e.stopPropagation(); toggleReveal(); };
        }

        // Auto-detect sensitive variable names while typing a new variable
        this.varNameInput.oninput = !v ? () => {
            if (userToggledProtect) return;
            const upper = this.varNameInput.value.toUpperCase();
            this.varProtectedInput.checked = SENSITIVE_KEYWORDS.some(k => upper.includes(k));
        } : null;

        // When protection checkbox changes, recompute mask
        this.varProtectedInput.onchange = () => {
            userToggledProtect = true;
            applyMask();
        };

        this.modalOverlay.classList.add('active');
        setTimeout(() => {
            if (v && isProtectedVar) {
                document.getElementById('btn-modal-reveal')?.focus();
            } else if (!v) {
                this.varNameInput.focus();
                this.varNameInput.setSelectionRange(this.varNameInput.value.length, this.varNameInput.value.length);
            } else {
                this.varValueInput.focus();
            }
        }, 50);
    }

    openCloneModal(v: EnvVar) {
        // Clone: pre-fill with the original values as a NEW variable (resetting all modal state first)
        this.openEditModal(undefined, v.name + '_copy');
        this.modalTitle.textContent = 'Clone Variable';
        this.modalSaveBtn.textContent = 'Create Clone';
        this.varValueInput.value = v.value;
        this.varProtectedInput.checked = isProtected(v.name) || SENSITIVE_KEYWORDS.some(k => v.name.toUpperCase().includes(k));
        this.varNameInput.focus();
        this.varNameInput.select();
    }

    closeEditModal() {
        this.modalOverlay.classList.remove('active');
        state.editingVar = null;
        // Always clean up — so next open starts fresh
        this.varValueInput.readOnly = false;
        this.varValueInput.style.opacity = '1';
        this.varValueInput.style.display = 'block';
        this.varNameInput.oninput = null;
        this.varProtectedInput.onchange = null;
        const mask = document.getElementById('var-value-mask') as HTMLElement;
        const revealBtn = document.getElementById('btn-modal-reveal') as HTMLElement;
        if (mask) mask.style.display = 'none';
        if (revealBtn) revealBtn.style.display = 'none';
    }

    private async handleEditSave() {
        const name = this.varNameInput.value.trim();
        const isProtectedChecked = this.varProtectedInput.checked;
        const multiContainer = $('modal-multi-value-container');

        let value = '';
        if (multiContainer && multiContainer.style.display === 'flex') {
            const fields = multiContainer.querySelectorAll('.multi-val-field') as NodeListOf<HTMLInputElement>;
            value = Array.from(fields).map(f => f.value.trim()).filter(v => !!v).join(';');
        } else {
            value = this.varValueInput.value.trim();
        }

        if (!name) {
            showToast('Name is required', 'error');
            return;
        }

        const isSystem = state.editingVar ? !!state.editingVar.isSystem : false;
        const success = await actionService.saveVariable(name, value, isSystem, isProtectedChecked);
        if (success) {
            await window.electronAPI.protectVars([name], isProtectedChecked);
            this.closeEditModal();
            await actionService.loadEnvVars(true);
        }
    }

    openConfirmModal(message: string, onConfirm: () => void) {
        this.confirmMessage.textContent = message;
        this.confirmActionBtn.onclick = () => {
            onConfirm();
            this.closeConfirmModal();
        };
        this.confirmOverlay.classList.add('active');
    }

    closeConfirmModal() {
        this.confirmOverlay.classList.remove('active');
        if (this.currentConfirmResolve) {
            this.currentConfirmResolve(false);
            this.currentConfirmResolve = null;
        }
    }

    public confirm(message: string): Promise<boolean> {
        return new Promise((resolve) => {
            if (this.currentConfirmResolve) {
                // Resolve previous if any (shouldn't happen with modals)
                this.currentConfirmResolve(false);
            }
            this.currentConfirmResolve = resolve;

            this.confirmMessage.textContent = message;

            this.confirmActionBtn.onclick = () => {
                this.confirmOverlay.classList.remove('active');
                this.currentConfirmResolve = null;
                resolve(true);
            };

            const cancelBtn = this.confirmOverlay.querySelector('#confirm-cancel') as HTMLElement;
            if (cancelBtn) {
                cancelBtn.onclick = () => {
                    this.closeConfirmModal();
                };
            }

            this.confirmOverlay.classList.add('active');
        });
    }

    openGroupModal() {
        const count = state.selectedVars.size;
        if (count < 2) {
            showToast('Select at least 2 variables to group', 'warning');
            return;
        }
        $('group-modal-count').textContent = count.toString();
        this.groupNameInput.value = '';
        this.groupModalOverlay.classList.add('active');
        this.groupNameInput.focus();
    }

    closeGroupModal() {
        this.groupModalOverlay.classList.remove('active');
    }

    private async handleGroupSave() {
        const name = this.groupNameInput.value.trim();
        if (!name) {
            showToast('Group name is required', 'error');
            return;
        }
        await groupingService.createGroupFromSelection(name);
        this.closeGroupModal();
    }

    async openOptimizeModal(name: string) {
        const v = getVarById(name);
        if (!v) return;

        showLoading(true);
        try {
            const result = await window.electronAPI.optimizeVar(name, v.value, true);
            if (result.success !== false && result.savings > 0) {
                const origEl = $('optimize-original');
                const newEl = $('optimize-new');
                const origCountEl = $('optimize-original-count');
                const newCountEl = $('optimize-new-count');
                const redValEl = $('optimize-reduction-value');
                const redPercEl = $('optimize-reduction-percent');

                if (origEl) origEl.textContent = v.value;
                if (newEl) newEl.textContent = result.optimized;
                if (origCountEl) origCountEl.textContent = v.value.length.toString();
                if (newCountEl) newCountEl.textContent = result.optimized.length.toString();
                if (redValEl) redValEl.textContent = result.savings.toString();

                const percent = Math.round((result.savings / v.value.length) * 100);
                if (redPercEl) redPercEl.textContent = percent.toString();

                // Store original value so Apply performs a clean single optimize operation
                (this as any)._currentOptimizeVar = { name, originalValue: v.value, value: result.optimized };

                this.optimizeOverlay.classList.add('active');
            } else {
                showToast(result.error || 'No optimization possible', 'warning');
            }
        } catch (err: any) {
            showToast('Failed to get optimization preview', 'error');
        } finally {
            showLoading(false);
        }
    }

    closeOptimizeModal() {
        this.optimizeOverlay.classList.remove('active');
    }

    private async handleOptimizeApply() {
        const data = (this as any)._currentOptimizeVar;
        if (data && data.name && data.originalValue !== undefined) {
            showLoading(true, `Optimizing ${data.name}...`);
            try {
                const result = await window.electronAPI.optimizeVar(data.name, data.originalValue, false);
                if (result.success !== false) {
                    showToast(`Optimized ${data.name} successfully`);
                    this.closeOptimizeModal();
                    await actionService.loadEnvVars(true);
                } else {
                    showToast(result.error || 'Failed to optimize variable', 'error');
                }
            } finally {
                showLoading(false);
            }
        }
    }

    async openImportReviewModal(vars: EnvVar[], options: {
        title?: string,
        mode?: 'import' | 'clone' | 'move' | 'copy-group' | 'rename-group',
        defaultPrefix?: string,
        defaultSeparator?: string,
        stripPrefix?: string
    } = {}) {
        const titleEl = document.querySelector('#import-review-modal-overlay h2');
        if (titleEl) titleEl.textContent = options.title || 'Import Review';

        const overlay = $('import-review-modal-overlay');
        const newList = $('import-review-new-list');
        const existingList = $('import-review-existing-list');
        const newCountEl = $('import-review-new-count');
        const existingCountEl = $('import-review-existing-count');
        const btnConfirm = $('import-review-confirm');
        const btnCancel = $('import-review-cancel');
        const btnClose = $('import-review-modal-close');
        const btnReveal = $('btn-import-review-reveal');

        const prefixInput = $('import-prefix-input') as HTMLInputElement;
        const separatorInput = $('import-separator-input') as HTMLInputElement;
        const deleteOriginalsCheck = $('import-delete-originals') as HTMLInputElement;
        const replaceSeparatorsCheck = $('import-replace-separators') as HTMLInputElement;
        const groupByPrefixCheck = $('import-group-by-prefix') as HTMLInputElement;
        const newSelectAll = $('import-new-select-all') as HTMLInputElement;
        const existingSelectAll = $('import-existing-select-all') as HTMLInputElement;

        let isRevealed = false;
        let prefix = options.defaultPrefix || '';
        let separator = options.defaultSeparator || '__';

        if (prefixInput) {
            prefixInput.value = prefix;
            prefixInput.oninput = () => {
                prefix = prefixInput.value.trim();
                renderLists();
            };
        }

        if (separatorInput) {
            separatorInput.value = separator;
            separatorInput.oninput = () => {
                separator = separatorInput.value;
                renderLists();
            };
        }

        if (groupByPrefixCheck) {
            groupByPrefixCheck.checked = false;
        }

        if (deleteOriginalsCheck) {
            deleteOriginalsCheck.checked = options.mode === 'move';
        }

        if (replaceSeparatorsCheck) {
            replaceSeparatorsCheck.checked = false;
            replaceSeparatorsCheck.onclick = () => renderLists();
        }

        if (newSelectAll) {
            newSelectAll.checked = true;
            newSelectAll.onchange = () => {
                const checks = newList.querySelectorAll('.import-new-check') as NodeListOf<HTMLInputElement>;
                checks.forEach(c => c.checked = newSelectAll.checked);
            };
        }

        if (existingSelectAll) {
            existingSelectAll.checked = true;
            existingSelectAll.onchange = () => {
                const checks = existingList.querySelectorAll('.import-overwrite-check') as NodeListOf<HTMLInputElement>;
                checks.forEach(c => c.checked = existingSelectAll.checked);
            };
        }

        const getFinalName = (origName: string) => {
            const doReplace = replaceSeparatorsCheck?.checked;
            const p = prefix ? `${prefix}${separator}` : '';

            let workingName = origName;
            if (options.stripPrefix) {
                const stripParts = splitVarName(options.stripPrefix);
                const origParts = splitVarName(origName);
                if (stripParts.length > 0 && origParts.length > stripParts.length && stripParts.every((seg, i) => origParts[i] === seg)) {
                    const origSep = origName.includes(':') && !origName.includes('__') ? ':' : '__';
                    workingName = origParts.slice(stripParts.length).join(origSep);
                } else if (workingName.startsWith(options.stripPrefix)) {
                    workingName = workingName.substring(options.stripPrefix.length);
                    if (workingName.startsWith('__')) workingName = workingName.substring(2);
                    else if (workingName.startsWith(':')) workingName = workingName.substring(1);
                }
            }

            const baseName = doReplace ? splitVarName(workingName).join(separator) : workingName;
            return p + baseName;
        };

        const renderLists = () => {
            newList.innerHTML = '';
            existingList.innerHTML = '';

            const newVars = vars.filter(v => !state.allEnvVars.some(ev => ev.name === getFinalName(v.name)));
            const existingVars = vars.filter(v => state.allEnvVars.some(ev => ev.name === getFinalName(v.name)));

            newCountEl.textContent = newVars.length.toString();
            existingCountEl.textContent = existingVars.length.toString();

            newVars.forEach(v => {
                const item = document.createElement('div');
                item.className = 'import-review-item';
                item.style.padding = '4px 8px';
                item.style.fontSize = '12px';
                item.style.display = 'flex';
                item.style.alignItems = 'center';
                item.style.gap = '8px';

                const finalName = getFinalName(v.name);
                const displayVal = isRevealed ? escapeHtml(v.value) : '********';
                const blurStyle = isRevealed ? '' : 'filter:blur(3px); opacity:0.5;';

                item.innerHTML = `
                    <input type="checkbox" checked class="import-new-check" data-original-name="${escapeHtml(v.name)}" />
                    <div style="flex:1">
                        <strong>${escapeHtml(finalName)}</strong>: <span class="review-val" style="${blurStyle}">${displayVal}</span>
                    </div>
                `;
                newList.appendChild(item);
            });

            existingVars.forEach(v => {
                const item = document.createElement('div');
                item.className = 'import-review-item-conflict';
                item.style.display = 'flex';
                item.style.alignItems = 'center';
                item.style.gap = '8px';
                item.style.padding = '6px 8px';
                item.style.background = 'rgba(255, 152, 0, 0.05)';
                item.style.border = '1px solid rgba(255, 152, 0, 0.2)';
                item.style.borderRadius = '4px';

                const finalName = getFinalName(v.name);
                const displayVal = isRevealed ? escapeHtml(v.value) : '********';
                const blurStyle = isRevealed ? '' : 'filter:blur(3px); opacity:0.5;';

                item.innerHTML = `
                    <input type="checkbox" checked class="import-overwrite-check" data-original-name="${escapeHtml(v.name)}" />
                    <div style="flex:1">
                        <div style="font-weight:bold; font-size:12px; color:var(--warning)">${escapeHtml(finalName)}</div>
                        <div style="font-size:11px; opacity:0.8; margin-top: 2px" class="review-val">
                           <span style="${blurStyle}">New: ${displayVal}</span>
                        </div>
                    </div>
                `;
                existingList.appendChild(item);
            });

            $('import-review-no-new').style.display = newVars.length === 0 ? 'block' : 'none';
            $('import-review-no-existing').style.display = existingVars.length === 0 ? 'block' : 'none';
        };

        renderLists();
        overlay.classList.add('active');

        if (btnReveal) {
            btnReveal.textContent = '👁️ Reveal Values';
            btnReveal.onclick = () => {
                isRevealed = !isRevealed;
                btnReveal.textContent = isRevealed ? '🙈 Hide Values' : '👁️ Reveal Values';
                renderLists();
            };
        }

        const close = () => overlay.classList.remove('active');
        btnCancel.onclick = close;
        btnClose.onclick = close;

        btnConfirm.onclick = async () => {
            const p = prefix ? `${prefix}${separator}` : '';
            const shouldGroup = groupByPrefixCheck?.checked && prefix;
            const shouldDelete = deleteOriginalsCheck?.checked;

            const newChecks = newList.querySelectorAll('.import-new-check:checked');
            const overwriteChecks = existingList.querySelectorAll('.import-overwrite-check:checked');

            const toImport: EnvVar[] = [];
            const originalNamesToDelete: string[] = [];

            newChecks.forEach(c => {
                const origName = (c as HTMLInputElement).dataset.originalName;
                const v = vars.find(x => x.name === origName);
                if (v) {
                    toImport.push({ ...v, name: getFinalName(origName!) });
                    if (shouldDelete) originalNamesToDelete.push(origName!);
                }
            });

            overwriteChecks.forEach(c => {
                const origName = (c as HTMLInputElement).dataset.originalName;
                const v = vars.find(x => x.name === origName);
                if (v) {
                    toImport.push({ ...v, name: getFinalName(origName!) });
                    if (shouldDelete) originalNamesToDelete.push(origName!);
                }
            });

            if (toImport.length > 0) {
                const { importService } = await import('../services/ImportService.js');
                await importService.processImport(toImport);

                // If it's a move, delete original variables respecting their scope
                if (shouldDelete && originalNamesToDelete.length > 0) {
                    const actualDelete = originalNamesToDelete.filter(old => !toImport.some(nt => nt.name === old));
                    const userDel = actualDelete.filter(n => !getVarById(n)?.isSystem);
                    const sysDel = actualDelete.filter(n => !!getVarById(n)?.isSystem);
                    if (userDel.length > 0) await window.electronAPI.deleteVars(userDel, false);
                    if (sysDel.length > 0) await window.electronAPI.deleteVars(sysDel, true);
                }

                if (shouldGroup || options.mode === 'copy-group' || options.mode === 'move' || (shouldDelete && prefix)) {
                    const groupName = prefix || 'Exported Group';
                    const names = toImport.map(v => v.name);
                    const { groupingService } = await import('../services/GroupingService.js');
                    await groupingService.createGroupFromList(groupName, names);
                }

                await actionService.loadEnvVars(true);
                showToast(`${shouldDelete ? 'Moved' : (options.mode === 'clone' ? 'Cloned' : 'Imported')} ${toImport.length} variables successfully`);
            }
            close();
        };
    }

    private parseHistoryTimestamp(ts: string): Date {
        if (!ts) return new Date(0);
        if (ts.includes('T') || ts.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(ts)) {
            return new Date(ts);
        }
        return new Date(ts.replace(' ', 'T') + 'Z');
    }

    private toLocalDayISO(d: Date): string {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    private currentHistoryVarName: string | undefined = undefined;

    async openHistoryModal(varName?: string) {
        this.currentHistoryVarName = varName;
        const overlay = $('history-overlay');
        const list = $('history-list');
        const title = $('history-modal-title');
        const closeBtn = $('history-modal-close');
        const cancelBtn = $('history-modal-cancel');
        const searchInput = $('history-search') as HTMLInputElement;
        const opFilter = $('history-op-filter') as HTMLSelectElement;
        const dayInput = $('history-day-input') as HTMLInputElement;
        const btnDeleteDayTop = $('btn-history-delete-day-top') as HTMLButtonElement;

        const close = () => overlay.classList.remove('active');
        closeBtn.onclick = close;
        cancelBtn.onclick = close;

        title.textContent = varName ? `History for ${varName}` : 'All Variable History';
        list.innerHTML = '<div style="padding:40px; text-align:center; color:var(--text-secondary);">Loading history logs...</div>';
        overlay.classList.add('active');

        // Reset filters
        this.historySearch = '';
        this.historyOpFilter = '';
        this.historySortBy = 'timestamp';
        this.historySortOrder = 'desc';
        this.historySelectedIds.clear();
        this.historyRevealedIds.clear();

        if (searchInput) searchInput.value = '';
        if (opFilter) opFilter.value = '';
        if (dayInput) dayInput.value = '';

        const selectAll = $('history-select-all') as HTMLInputElement;
        if (selectAll) {
            selectAll.checked = false;
            selectAll.onclick = () => this.toggleHistorySelectionAll(selectAll.checked);
        }

        const btnDeleteBulk = $('btn-history-delete-bulk');
        if (btnDeleteBulk) {
            btnDeleteBulk.style.display = 'none';
            btnDeleteBulk.onclick = () => this.handleHistoryDelete([...this.historySelectedIds]);
        }

        if (btnDeleteDayTop) {
            btnDeleteDayTop.onclick = async () => {
                if (!dayInput?.value) {
                    showToast('Select a day first', 'error');
                    return;
                }
                const dayISO = dayInput.value;
                const dateLabel = new Date(`${dayISO}T00:00:00`).toLocaleDateString();
                this.openConfirmModal(`Delete all history entries from ${dateLabel}?`, async () => {
                    const res = await window.electronAPI.deleteHistoryByDay(dayISO);
                    if (res.success) {
                        showToast(`Deleted ${res.count} entr${res.count === 1 ? 'y' : 'ies'} from ${dateLabel}`);
                        this.historyData = await window.electronAPI.getVarHistory(this.currentHistoryVarName);
                        this.historySelectedIds.clear();
                        this.renderHistory();
                    } else {
                        showToast(`Failed to delete day logs: ${res.error}`, 'error');
                    }
                });
            };
        }

        try {
            this.historyData = await window.electronAPI.getVarHistory(varName);

            // Wire listeners
            if (searchInput) {
                searchInput.oninput = () => {
                    this.historySearch = searchInput.value.toLowerCase();
                    this.renderHistory();
                };
            }
            if (opFilter) {
                opFilter.onchange = () => {
                    this.historyOpFilter = opFilter.value;
                    this.renderHistory();
                };
            }

            document.querySelectorAll('.history-sort-col').forEach(el => {
                const col = (el as HTMLElement).dataset.sort!;
                (el as HTMLElement).onclick = () => {
                    if (this.historySortBy === col) {
                        this.historySortOrder = this.historySortOrder === 'asc' ? 'desc' : 'asc';
                    } else {
                        this.historySortBy = col;
                        this.historySortOrder = col === 'timestamp' ? 'desc' : 'asc';
                    }
                    this.updateHistorySortUI();
                    this.renderHistory();
                };
            });

            this.updateHistorySortUI();
            this.renderHistory();

        } catch (err) {
            list.innerHTML = `<div style="padding:40px; text-align:center; color:var(--error-color);">Failed to load history: ${err}</div>`;
        }
    }

    private updateHistorySortUI() {
        document.querySelectorAll('.history-sort-col').forEach(el => {
            const col = (el as HTMLElement).dataset.sort;
            const icon = el.querySelector('.sort-icon') as HTMLElement;
            if (col === this.historySortBy) {
                el.classList.add('active-sort');
                if (icon) icon.textContent = this.historySortOrder === 'asc' ? '↑' : '↓';
                (el as HTMLElement).style.color = 'var(--accent-primary)';
            } else {
                el.classList.remove('active-sort');
                if (icon) icon.textContent = '↕';
                (el as HTMLElement).style.color = 'var(--text-muted)';
            }
        });
    }

    private renderHistory() {
        const list = $('history-list');
        const overlay = $('history-overlay');

        // Filter
        let filtered = this.historyData.filter(item => {
            const matchesSearch = !this.historySearch ||
                item.variable_name.toLowerCase().includes(this.historySearch) ||
                (item.old_value || '').toLowerCase().includes(this.historySearch) ||
                (item.new_value || '').toLowerCase().includes(this.historySearch);

            const matchesOp = !this.historyOpFilter || item.operation === this.historyOpFilter;

            return matchesSearch && matchesOp;
        });

        // Sort
        filtered.sort((a, b) => {
            let vA = a[this.historySortBy] || '';
            let vB = b[this.historySortBy] || '';

            if (this.historySortBy === 'timestamp') {
                vA = this.parseHistoryTimestamp(vA).getTime();
                vB = this.parseHistoryTimestamp(vB).getTime();
            } else {
                vA = String(vA).toLowerCase();
                vB = String(vB).toLowerCase();
            }

            if (vA < vB) return this.historySortOrder === 'asc' ? -1 : 1;
            if (vA > vB) return this.historySortOrder === 'asc' ? 1 : -1;
            return 0;
        });

        list.innerHTML = '';
        if (filtered.length === 0) {
            list.innerHTML = '<div style="padding:40px; text-align:center; color:var(--text-secondary);">No matching history found.</div>';
            return;
        }

        filtered.forEach(item => {
            const row = document.createElement('div');
            // Column layout: Checkbox, Operation, Name (+ Badge), Timestamp, Value Change, Actions
            row.style.cssText = 'display:grid; grid-template-columns: 40px 60px 140px 130px 1fr 140px; gap:12px; padding:12px 24px; border-bottom:1px solid var(--border-default); align-items:center; transition:0.2s;';

            const isSelected = this.historySelectedIds.has(item.id);
            if (isSelected) row.style.background = 'rgba(124, 106, 255, 0.05)';

            const parsedDate = this.parseHistoryTimestamp(item.timestamp);
            const timestamp = parsedDate.toLocaleString();
            const dayISO = this.toLocalDayISO(parsedDate);
            const opColor = item.operation === 'CREATE' ? 'var(--success)' :
                (item.operation === 'DELETE' ? 'var(--error)' :
                    (item.operation === 'PROTECT' || item.operation === 'UNPROTECT' ? 'var(--warning)' : 'var(--accent-primary)'));
            const protectionBadge = item.was_protected ? '<span style="color:var(--error); font-size:9px; font-weight:bold; margin-left:6px; letter-spacing:0.05em; vertical-align:middle;">[PROTECTED]</span>' : '';

            const isRevealed = this.historyRevealedIds.has(item.id);
            const mask = '••••••••';

            const renderValue = (val: string | null) => {
                if (!val) return '';
                if (item.was_protected && !isRevealed) return mask;
                return val;
            };

            let valueChange = '';
            if (item.operation === 'CREATE') {
                valueChange = `<span style="color:var(--success);">Created with:</span> <code style="font-size:11px; white-space:pre-wrap; word-break:break-all;">${escapeHtml(renderValue(item.new_value))}</code>`;
            } else if (item.operation === 'DELETE') {
                valueChange = `<span style="color:var(--error);">Deleted (was:</span> <code style="font-size:11px; white-space:pre-wrap; word-break:break-all;">${escapeHtml(renderValue(item.old_value))}</code>)`;
            } else if (item.operation === 'PROTECT' || item.operation === 'UNPROTECT') {
                const action = item.operation === 'PROTECT' ? 'Protected' : 'Unprotected';
                const color = item.operation === 'PROTECT' ? 'var(--error)' : 'var(--success)';
                valueChange = `<span style="color:${color}; font-weight:600;">${action}</span> the variable <code style="font-size:11px; white-space:pre-wrap; word-break:break-all;">${escapeHtml(renderValue(item.new_value))}</code>`;
            } else {
                const oldVal = renderValue(item.old_value);
                const newVal = renderValue(item.new_value);
                const isSameValue = item.old_value === item.new_value;

                if (isSameValue) {
                    valueChange = `<div style="font-size:11px; color:var(--text-muted);"><span style="color:var(--warning); font-weight:600;">Security Change:</span> Protection status modified for <code style="white-space:pre-wrap; word-break:break-all;">${escapeHtml(newVal)}</code></div>`;
                } else {
                    valueChange = `
                        <div style="display:flex; flex-direction:column; gap:4px;">
                            <div style="font-size:11px; color:var(--text-muted); text-decoration:line-through; white-space:pre-wrap; word-break:break-all;">${escapeHtml(oldVal)}</div>
                            <div style="font-size:11px; color:var(--text-primary); font-weight:500; white-space:pre-wrap; word-break:break-all;">${escapeHtml(newVal)}</div>
                        </div>
                    `;
                }
            }

            const revealIcon = isRevealed ? '🫣' : '👁️';
            const revealBtn = item.was_protected ? `<button class="btn-icon btn-xs btn-history-reveal" data-id="${item.id}" title="${isRevealed ? 'Hide' : 'Reveal'} value" style="margin-left: 8px;">${revealIcon}</button>` : '';

            const currentVar = state.allEnvVars.find(v => v.name === item.variable_name);
            const currentValue = currentVar ? currentVar.value : null;
            const currentProtection = state.protectedVars.has(item.variable_name);

            let targetValue: string | null = null;
            if (item.operation === 'CREATE') {
                targetValue = item.new_value;
            } else if (['UPDATE', 'OPTIMIZE', 'DELETE', 'PROTECT', 'UNPROTECT'].includes(item.operation)) {
                targetValue = item.old_value;
            }

            const isStateDifferent = targetValue !== currentValue || !!item.was_protected !== currentProtection;
            const canRestore = item.operation !== 'RESTORE' && targetValue !== null && isStateDifferent;
            const restoreBtn = canRestore ? `<button class="btn btn-secondary btn-xs btn-restore" data-id="${item.id}" title="Restore this version">Restore</button>` : '';

            row.innerHTML = `
                <span><input type="checkbox" class="history-item-check" data-id="${item.id}" ${isSelected ? 'checked' : ''} /></span>
                <span style="color:${opColor}; font-weight:600; font-size:11px;">${item.operation}</span>
                <div style="display:flex; align-items:center; overflow:hidden;">
                    <span style="font-weight:500; font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(item.variable_name)}">${escapeHtml(item.variable_name)}</span>
                    ${protectionBadge}
                </div>
                <span style="font-size:11px; color:var(--text-muted);">${timestamp}</span>
                <div style="display:flex; align-items:center; gap:8px; overflow:hidden;">
                    <div style="flex:1; overflow:hidden;">${valueChange}</div>
                    ${revealBtn}
                </div>
                <div style="text-align:right; display:flex; gap:8px; justify-content:flex-end;">
                    ${restoreBtn}
                    <button class="btn btn-secondary btn-xs btn-history-delete-day" data-day="${dayISO}" title="Delete all entries from this day">Delete Day</button>
                    <button class="btn btn-danger btn-xs btn-history-delete" data-id="${item.id}" title="Delete this entry">Delete Entry</button>
                </div>
            `;

            row.querySelector('.history-item-check')?.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleHistorySelection(item.id, (e.target as HTMLInputElement).checked);
            });

            row.querySelector('.btn-restore')?.addEventListener('click', () => {
                const label = item.operation === 'DELETE' ? `bring back ${item.variable_name}?` : `restore ${item.variable_name} to this value?`;
                this.openConfirmModal(`Restore will ${label}`, async () => {
                    const res = await window.electronAPI.restoreVar(item.id);
                    if (res.success) {
                        showToast(`${item.variable_name} restored!`, 'success');
                        overlay.classList.remove('active');
                        await actionService.loadEnvVars(true);
                    } else {
                        showToast(`Restore failed: ${res.error}`, 'error');
                    }
                });
            });

            row.querySelector('.btn-history-reveal')?.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.historyRevealedIds.has(item.id)) this.historyRevealedIds.delete(item.id);
                else this.historyRevealedIds.add(item.id);
                this.renderHistory();
            });

            row.querySelector('.btn-history-delete')?.addEventListener('click', () => {
                this.handleHistoryDelete([item.id]);
            });

            row.querySelector('.btn-history-delete-day')?.addEventListener('click', async () => {
                const dateLabel = parsedDate.toLocaleDateString();
                this.openConfirmModal(`Delete all history entries from ${dateLabel}?`, async () => {
                    const res = await window.electronAPI.deleteHistoryByDay(dayISO);
                    if (res.success) {
                        showToast(`Deleted ${res.count} entr${res.count === 1 ? 'y' : 'ies'} from ${dateLabel}`);
                        this.historyData = await window.electronAPI.getVarHistory(this.currentHistoryVarName);
                        this.historySelectedIds.clear();
                        this.renderHistory();
                    } else {
                        showToast(`Failed to delete day logs: ${res.error}`, 'error');
                    }
                });
            });

            list.appendChild(row);
        });

        this.updateHistoryToolbar();
    }

    private toggleHistorySelection(id: string, selected: boolean) {
        if (selected) this.historySelectedIds.add(id);
        else this.historySelectedIds.delete(id);

        // Update Select All state
        const allChecks = document.querySelectorAll('.history-item-check') as NodeListOf<HTMLInputElement>;
        const selectAll = $('history-select-all') as HTMLInputElement;
        if (selectAll) {
            const allChecked = Array.from(allChecks).every(c => c.checked);
            const someChecked = Array.from(allChecks).some(c => c.checked);
            selectAll.checked = allChecked;
            selectAll.indeterminate = someChecked && !allChecked;
        }

        this.updateHistoryToolbar();
    }

    private toggleHistorySelectionAll(selected: boolean) {
        const checks = document.querySelectorAll('.history-item-check') as NodeListOf<HTMLInputElement>;
        checks.forEach(c => {
            const id = c.dataset.id!;
            c.checked = selected;
            if (selected) this.historySelectedIds.add(id);
            else this.historySelectedIds.delete(id);
        });
        this.updateHistoryToolbar();
    }

    private updateHistoryToolbar() {
        const count = this.historySelectedIds.size;
        const btnDelete = $('btn-history-delete-bulk');
        const countEl = $('history-selection-count');

        if (btnDelete && countEl) {
            btnDelete.style.display = count > 0 ? 'flex' : 'none';
            countEl.textContent = count > 1 ? `(${count})` : '';
        }
    }

    private async handleHistoryDelete(ids: string[]) {
        if (ids.length === 0) return;

        const message = ids.length === 1
            ? "Are you sure you want to delete this history log entry?"
            : `Are you sure you want to delete ${ids.length} history log entries?`;

        this.openConfirmModal(message, async () => {
            const res = await window.electronAPI.deleteHistory(ids);
            if (res.success) {
                showToast(ids.length === 1 ? 'History entry deleted' : `${ids.length} entries deleted`);
                // Remove from local data and render
                this.historyData = this.historyData.filter(h => !ids.includes(h.id));
                ids.forEach(id => this.historySelectedIds.delete(id));
                this.renderHistory();
            } else {
                showToast(`Failed to delete: ${res.error}`, 'error');
            }
        });
    }

    openViewModal(v: EnvVar) {
        const overlay = $('view-value-overlay');
        const title = $('view-value-title');
        const nameLabel = $('view-value-name-label');
        const content = $('view-value-content') as HTMLTextAreaElement;
        const gridContainer = $('view-value-grid-container');
        const grid = $('view-value-grid');

        const closeBtn = $('view-value-close');
        const cancelBtn = $('view-value-cancel');
        const copyBtn = $('view-value-copy');

        const close = () => overlay.classList.remove('active');
        closeBtn.onclick = close;
        cancelBtn.onclick = close;

        title.textContent = v.name;
        nameLabel.textContent = `Value of ${v.name}`;

        const isProtectedVar = isProtected(v.name);
        const displayValue = isProtectedVar ? '********' : v.value;

        copyBtn.onclick = (e) => {
            navigator.clipboard.writeText(v.value);
            handleCopyFeedback(e.currentTarget as HTMLButtonElement);
        };

        if (!isProtectedVar && v.value.includes(';') && isPathLike(v.value)) {
            content.style.display = 'none';
            gridContainer.style.display = 'flex';
            grid.innerHTML = '';

            v.value.split(';').map(p => p.trim()).filter(p => !!p).forEach(p => {
                const row = document.createElement('div');
                row.className = 'multi-path-row';
                row.style.cssText = 'display:flex; align-items:center; gap:8px; padding:8px; background:var(--bg-tertiary); border:1px solid var(--border-default); border-radius:4px; transition:0.2s;';

                row.innerHTML = `
                    <div style="flex:1; overflow:hidden; text-overflow:ellipsis; font-family:var(--font-mono); font-size:12px; color:var(--text-primary);">
                        ${escapeHtml(p)}
                    </div>
                    <button class="btn-icon btn-open-sub" title="Open in Explorer">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    </button>
                `;

                row.querySelector('.btn-open-sub')!.addEventListener('click', () => {
                    const isFile = p.includes('.') || p.endsWith('.txt');
                    if (isFile) window.electronAPI.showItemInFolder(p);
                    else window.electronAPI.openPath(p);
                });

                grid.appendChild(row);
            });
        } else {
            content.style.display = 'block';
            gridContainer.style.display = 'none';
            content.value = displayValue;
        }

        overlay.classList.add('active');
    }
    async openOsVarsModal() {
        const overlay = $('os-vars-overlay');
        const list = $('os-vars-list');
        const closeBtn = $('os-vars-close');
        const cancelBtn = $('os-vars-cancel');

        const close = () => overlay.classList.remove('active');
        closeBtn.onclick = close;
        cancelBtn.onclick = close;

        list.innerHTML = '<div style="padding:20px; text-align:center; color:var(--text-secondary);">Loading system variables...</div>';
        overlay.classList.add('active');

        // Reset OS vars selection
        this.osVarsSelectedKeys.clear();
        this.osVarsData = {};
        const checkAll = $('os-vars-check-all') as HTMLInputElement;
        if (checkAll) checkAll.checked = false;
        this.updateOsVarsSelectionStats();

        try {
            const categories = await window.electronAPI.getOsVars() as any as Record<string, Record<string, string>>;
            list.innerHTML = '';

            Object.keys(categories).forEach(cat => {
                const vars = categories[cat];
                const sortedKeys = Object.keys(vars).sort();

                if (sortedKeys.length > 0) {
                    const header = document.createElement('div');
                    header.style.cssText = 'padding:14px 20px; background:var(--bg-tertiary); font-weight:700; font-size:11px; border-bottom: 2px solid var(--border-default); color:var(--accent-primary); text-transform:uppercase; letter-spacing:0.1em;';
                    header.textContent = cat;
                    list.appendChild(header);

                    sortedKeys.forEach(key => {
                        this.osVarsData[key] = vars[key];
                        // Using shared robust case-insensitive helper
                        const isProtectedVar = isProtected(key);

                        const item = document.createElement('div');
                        item.className = 'os-var-row';
                        item.style.cssText = 'padding:12px 20px; border-bottom:1px solid var(--border-subtle); display:flex; flex-direction:column; gap:6px; transition: 0.2s;';
                        item.onmouseover = () => item.style.background = 'rgba(255,255,255,0.02)';
                        item.onmouseout = () => item.style.background = 'transparent';

                        item.innerHTML = `
                            <div style="display: flex; align-items: center; gap: 10px;">
                                <input type="checkbox" class="os-var-check" data-key="${escapeHtml(key)}" style="margin-right: 4px;" />
                                <div style="font-weight:700; color:var(--accent-primary-hover); font-size:13px; font-family: var(--font-mono);">${escapeHtml(key)}</div>
                                <div style="margin-left: auto; display: flex; gap: 4px;">
                                    <button class="btn btn-secondary btn-xs btn-protect ${isProtectedVar ? 'active' : ''}" title="Toggle Protection">🛡️</button>
                                    <button class="btn btn-secondary btn-xs btn-copy-os-key" title="Copy Key Only">Key</button>
                                    <button class="btn btn-secondary btn-xs btn-copy-os-val" title="Copy Value Only">Value</button>
                                    <button class="btn btn-secondary btn-xs btn-copy-os-wrapped" title="Copy Key with wrapping symbols (%Key% / $Key)">Wrapped</button>
                                </div>
                            </div>
                            <div style="display: flex; align-items: center; gap: 8px; padding-left: 28px;">
                                <button class="btn-icon btn-reveal-os" title="${state.revealedVars.has(key) ? 'Hide' : 'Show'} value" style="padding: 2px; display: ${isProtectedVar ? 'inline-flex' : 'none'};">
                                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                                        <circle cx="12" cy="12" r="3"></circle>
                                    </svg>
                                </button>
                                <div class="os-var-value" style="font-family:var(--font-mono); font-size:11px; word-break:break-all; color:var(--text-secondary); opacity:0.85;">
                                    ${escapeHtml(getMaskedValue(key, vars[key], state.revealedVars.has(key)))}
                                </div>
                            </div>
                        `;

                        const btnProtect = item.querySelector('.btn-protect') as HTMLElement;
                        btnProtect?.addEventListener('click', () => this.toggleOsProtection(key, btnProtect));
                        item.querySelector('.btn-copy-os-key')?.addEventListener('click', () => this.copyOsValue(key, true));
                        item.querySelector('.btn-copy-os-val')?.addEventListener('click', () => this.copyOsValue(key, false));
                        item.querySelector('.btn-copy-os-wrapped')?.addEventListener('click', () => this.copyOsKeyWrapped(key));

                        const btnReveal = item.querySelector('.btn-reveal-os') as HTMLElement;
                        if (btnReveal) {
                            btnReveal.addEventListener('click', (e) => {
                                e.stopPropagation();
                                const isNowRevealed = !state.revealedVars.has(key);

                                if (isNowRevealed) state.revealedVars.add(key);
                                else state.revealedVars.delete(key);

                                const valueDiv = item.querySelector('.os-var-value') as HTMLElement;
                                if (valueDiv) {
                                    valueDiv.textContent = getMaskedValue(key, vars[key], isNowRevealed);
                                }
                                btnReveal.title = isNowRevealed ? 'Hide value' : 'Show value';
                            });
                        }

                        const check = item.querySelector('.os-var-check') as HTMLInputElement;
                        check.onchange = () => {
                            if (check.checked) this.osVarsSelectedKeys.add(key);
                            else this.osVarsSelectedKeys.delete(key);
                            this.updateOsVarsSelectionStats();
                        };

                        list.appendChild(item);
                    });
                }
            });

            if (list.innerHTML === '') {
                list.innerHTML = '<div style="padding:40px; text-align:center; color:var(--text-secondary);">No system variables found.</div>';
            }
        } catch (err: any) {
            list.innerHTML = `<div style="padding:40px; text-align:center; color:var(--error-color);">Failed to load Registry variables: ${err.message}</div>`;
        }
    }

    private updateOsVarsSelectionStats() {
        const stats = $('os-vars-selection-stats');
        const count = $('os-vars-selected-count');
        if (stats && count) {
            stats.style.display = this.osVarsSelectedKeys.size > 0 ? 'inline-block' : 'none';
            count.textContent = this.osVarsSelectedKeys.size.toString();
        }
    }

    public copyOsValue(key: string, isKeyOnly: boolean = false) {
        const val = this.osVarsData[key] || '';
        const text = isKeyOnly ? key : val;
        navigator.clipboard.writeText(text);
        showToast(`${isKeyOnly ? 'Key' : 'Value'} copied to clipboard`);
    }

    public async copyOsKeyWrapped(key: string) {
        const info = await window.electronAPI.getOsInfo();
        const isWin = info.platform === 'win32';
        const wrapped = isWin ? `%${key}%` : `$${key}`;
        navigator.clipboard.writeText(wrapped);
        showToast(`Wrapped key copied: ${wrapped}`);
    }

    public async toggleOsProtection(key: string, btn: HTMLElement) {
        const success = await actionService.toggleProtection(key);
        if (success) {
            const isProtectedVar = isProtected(key);
            btn.classList.toggle('active', isProtectedVar);

            // Also toggle value masking and reveal button in the UI
            const row = btn.closest('.os-var-row');
            if (row) {
                const revealBtn = row.querySelector('.btn-reveal-os') as HTMLElement;
                if (revealBtn) revealBtn.style.display = isProtectedVar ? 'inline-flex' : 'none';
                const valueDiv = row.querySelector('.os-var-value') as HTMLElement;
                if (valueDiv) {
                    const rawValue = this.osVarsData[key] || '';
                    valueDiv.textContent = getMaskedValue(key, rawValue, state.revealedVars.has(key));
                }
            }
        }
    }

    private async handleOsExport(format: string, isMasked: boolean, stripPrefix: boolean = false) {
        const selectedKeys = this.osVarsSelectedKeys.size > 0 ? Array.from(this.osVarsSelectedKeys) : Object.keys(this.osVarsData);
        if (selectedKeys.length === 0) {
            showToast('No OS variables to export', 'warning');
            return;
        }

        const dataToExport = selectedKeys.map(k => ({
            name: k,
            value: this.osVarsData[k],
            isProtected: state.protectedVars.has(k)
        }));

        if (format === 'script') {
            this.openScriptExportModal(dataToExport, isMasked, stripPrefix);
        } else {
            const action = (['html', 'pdf', 'json', 'json-hierarchy', 'csv', 'txt'].includes(format)) ? 'browser' : (format === 'docx' ? 'editor' : 'save');
            const res = await window.electronAPI.exportEnvVars(dataToExport, format, isMasked, undefined, undefined, action, false, false, stripPrefix);
            if (res?.success) {
                if (action === 'save') showToast(`Exported ${format.toUpperCase()} successfully`);
            } else if (res?.error && res.error !== 'cancelled' && res.error !== 'Cancelled') {
                showToast(`Export failed: ${res.error}`, 'error');
            }
        }
    }

    openScriptExportModal(vars: any[], isMasked: boolean, stripPrefix: boolean = false) {
        const overlay = $('script-export-overlay');
        if (!overlay) return;

        const preview = $('script-export-preview');
        const closeBtn = $('script-export-close');
        const cancelBtn = $('script-export-cancel');
        const saveBtn = $('script-export-save');
        const modeButtons = overlay.querySelectorAll('.export-mode-btn');
        const maskCheckbox = $('export-mask-protected') as HTMLInputElement;
        const maskBlankCheckbox = $('export-mask-blank') as HTMLInputElement;
        const excludeCheckbox = $('export-exclude-protected') as HTMLInputElement;
        const stripPrefixCheckbox = $('export-strip-prefix') as HTMLInputElement;
        const githubRepoInput = $('github-repo-input') as HTMLInputElement;
        const appSettingsEnvInput = $('appsettings-env-input') as HTMLInputElement;
        const appSettingsIncludePrefixInput = $('appsettings-include-prefix') as HTMLInputElement;

        if (stripPrefixCheckbox) stripPrefixCheckbox.checked = stripPrefix;
        if (appSettingsIncludePrefixInput) appSettingsIncludePrefixInput.checked = !stripPrefix;

        const stripVarPrefix = (rawName: string): string => {
            const cleaned = String(rawName ?? '').replace(/^(__|:)+/, '');
            const match = cleaned.match(/^.+?(__|:)(.+)$/);
            return match ? match[2] : rawName;
        };

        const activeBtn = overlay.querySelector('.export-mode-btn.active') as HTMLElement;
        let currentMode = activeBtn?.dataset.mode || 'standard';

        const osSelect = $('export-os-select') as HTMLSelectElement;
        const winCmdSelect = $('export-windows-cmd') as HTMLSelectElement;
        const winCmdContainer = $('windows-cmd-container');

        // Initialize OS selection based on current platform
        const isWinPlatform = navigator.userAgent.toLowerCase().includes('win');
        if (osSelect) {
            osSelect.value = isWinPlatform ? 'windows' : 'linux';
            if (winCmdContainer) winCmdContainer.style.display = isWinPlatform ? 'block' : 'none';
        }

        const updatePreview = async () => {
            try {
                const currentMaskedMaster = maskCheckbox?.checked ?? isMasked;
                const currentExclude = excludeCheckbox?.checked ?? false;
                const currentBlank = maskBlankCheckbox?.checked ?? false;

                const filteredVars = currentExclude ? vars.filter(v => !v.isProtected) : vars;
                const sample = filteredVars.slice(0, 3);
                let text = '';
                // Determine the final mask string to use
                const maskString = currentBlank ? '' : '********';
                const isActiveMasking = currentMaskedMaster && !currentExclude;

                const targetOs = osSelect?.value || (navigator.userAgent.toLowerCase().includes('win') ? 'windows' : 'linux');
                const isWin = targetOs === 'windows';
                const winCmd = winCmdSelect?.value || 'set';

                const githubOptions = $('github-options-container');
                const githubInput = githubRepoInput;
                const appSettingsOptions = $('appsettings-options-container');
                const envDatalist = $('env-datalist');

                if (winCmdContainer) winCmdContainer.style.display = isWin ? 'block' : 'none';

                // Show/hide OS selection container based on mode
                const osSelectionContainer = $('os-selection-container');
                if (osSelectionContainer) {
                    osSelectionContainer.style.display = currentMode === 'standard' ? 'grid' : 'none';
                }

                if (githubOptions) {
                    githubOptions.style.display = currentMode === 'github' ? 'block' : 'none';
                }
                if (appSettingsOptions) {
                    appSettingsOptions.style.display = currentMode === 'appsettings' ? 'block' : 'none';
                }

                // Initial load of environments when switching to App Settings mode
                if (currentMode === 'appsettings' && envDatalist && envDatalist.children.length === 0) {
                    const envs = await window.electronAPI.getEnvironments();
                    envDatalist.innerHTML = envs.map((e: string) => `<option value="${escapeHtml(e)}">`).join('');
                }

                const repo = githubInput?.value || '';
                const repoFlag = repo ? ` --repo ${repo}` : '';
                const env = appSettingsEnvInput?.value || '';
                const currentStripPrefix = stripPrefixCheckbox?.checked ?? false;
                const includePrefix = !currentStripPrefix && (appSettingsIncludePrefixInput?.checked ?? true);

                if (currentMode === 'github') {
                    text += `echo Y | gh auth login --web --git-protocol https\n\n`;
                }

                if (currentMode === 'appsettings') {
                    const fileName = env ? `appsettings.${env}.json` : 'appsettings.json';
                    text = `// File: ${fileName}\n`;

                    // Build hierarchy and handle array conversion (matching main.ts logic)
                    const data: any = {};
                    sample.forEach(v => {
                        let name = includePrefix ? v.name : stripVarPrefix(v.name);

                        const val = (v.isProtected && isActiveMasking) ? maskString : v.value;
                        const pathParts = name.split(/__|:/).filter((p: string) => !!p);
                        let curr = data;
                        for (let i = 0; i < pathParts.length; i++) {
                            const seg = pathParts[i];
                            if (i === pathParts.length - 1) {
                                curr[seg] = val;
                            } else {
                                if (!curr[seg] || typeof curr[seg] !== 'object') curr[seg] = {};
                                curr = curr[seg];
                            }
                        }
                    });

                    const convertToArray = (obj: any): any => {
                        if (obj === null || typeof obj !== 'object') return obj;
                        const keys = Object.keys(obj);
                        const isAllNumeric = keys.length > 0 && keys.every(k => /^\d+$/.test(k));
                        if (isAllNumeric) {
                            const sortedKeys = keys.map(Number).sort((a, b) => a - b);
                            const minKey = sortedKeys[0];
                            const arr: any[] = [];
                            keys.forEach(k => {
                                const index = parseInt(k, 10);
                                const arrayIdx = minKey === 1 ? index - 1 : index;
                                if (arrayIdx >= 0) arr[arrayIdx] = convertToArray(obj[k]);
                            });
                            return arr;
                        }
                        Object.keys(obj).forEach(k => { obj[k] = convertToArray(obj[k]); });
                        return obj;
                    };

                    const finalData = convertToArray(data);
                    let jsonStr = JSON.stringify(finalData, null, 2);
                    if (filteredVars.length > 3) {
                        jsonStr = jsonStr.replace(/\n\}$/, ',\n  "..." \n}');
                    }
                    text += jsonStr;
                } else if (!isWin && currentMode === 'standard') {
                    // Linux format: cat <<EOF >> ~/.bashrc
                    text += `cat <<EOF >> ~/.bashrc\n`;
                    sample.forEach(v => {
                        const varName = currentStripPrefix ? stripVarPrefix(v.name) : v.name;
                        const val = (v.isProtected && isActiveMasking) ? maskString : v.value;
                        text += `export ${varName}="${val}"\n`;
                    });
                    if (filteredVars.length > 3) text += `# ... and ${filteredVars.length - 3} more\n`;
                    text += `EOF\n\nsource ~/.bashrc\n`;
                } else {
                    sample.forEach(v => {
                        const varName = currentStripPrefix ? stripVarPrefix(v.name) : v.name;
                        const val = (v.isProtected && isActiveMasking) ? maskString : v.value;
                        if (currentMode === 'standard') {
                            if (isWin) {
                                if (winCmd === 'setx') {
                                    text += `setx ${varName} "${val}"\n`;
                                } else if (winCmd === 'powershell') {
                                    text += `[Environment]::SetEnvironmentVariable("${varName}", "${val}", "User")\n`;
                                } else {
                                    text += `set ${varName}=${val}\n`;
                                }
                            } else {
                                text += `export ${varName}="${val}"\n`;
                            }
                        } else if (currentMode === 'aws') {
                            text += `export AWS_${varName.toUpperCase()}="${val}"\n`;
                        } else if (currentMode === 'azure') {
                            text += `az configure --defaults ${varName}="${val}"\n`;
                        } else if (currentMode === 'terraform') {
                            text += `${varName.toLowerCase()} = "${val}"\n`;
                        } else if (currentMode === 'github') {
                            text += `gh secret set ${varName} -b"${val}"${repoFlag}\n`;
                        }
                    });
                    if (filteredVars.length > 3 && currentMode !== 'appsettings') text += `# ... and ${filteredVars.length - 3} more\n`;
                }

                // Add pause to preview (unless it's terraform-style or appsettings)
                if (currentMode !== 'terraform' && currentMode !== 'appsettings' && (isWin || (currentMode !== 'standard'))) {
                    text += '\n';
                    if (isWin) {
                        if (winCmd === 'powershell') {
                            text += `Read-Host "Press any key to continue..."\n`;
                        } else {
                            text += `pause\n`;
                        }
                    } else {
                        text += `read -p "Press any key to continue..."\n`;
                    }
                }

                if (preview) preview.textContent = text;
            } catch (err: any) {
                console.error("updatePreview failed:", err);
            }
        };

        // Event listeners
        if (osSelect) osSelect.onchange = updatePreview;
        if (winCmdSelect) winCmdSelect.onchange = updatePreview;
        if (githubRepoInput) githubRepoInput.oninput = updatePreview;
        if (appSettingsEnvInput) appSettingsEnvInput.oninput = updatePreview;
        if (stripPrefixCheckbox) {
            stripPrefixCheckbox.onchange = () => {
                if (appSettingsIncludePrefixInput) {
                    appSettingsIncludePrefixInput.checked = !stripPrefixCheckbox.checked;
                }
                updatePreview();
            };
        }
        if (appSettingsIncludePrefixInput) {
            appSettingsIncludePrefixInput.onchange = () => {
                if (stripPrefixCheckbox) {
                    stripPrefixCheckbox.checked = !appSettingsIncludePrefixInput.checked;
                }
                updatePreview();
            };
        }
        const syncCheckboxes = () => {
            const isMasterOn = maskCheckbox?.checked ?? false;
            if (maskBlankCheckbox) {
                maskBlankCheckbox.disabled = !isMasterOn;
                const parent = maskBlankCheckbox.parentElement;
                if (parent) parent.style.opacity = isMasterOn ? '1' : '0.5';
                if (!isMasterOn) maskBlankCheckbox.checked = false;
            }
            if (excludeCheckbox) {
                excludeCheckbox.disabled = !isMasterOn;
                const parent = excludeCheckbox.parentElement;
                if (parent) parent.style.opacity = isMasterOn ? '1' : '0.5';
                if (!isMasterOn) excludeCheckbox.checked = false;
            }
        };

        if (maskCheckbox) {
            maskCheckbox.checked = isMasked;
            maskCheckbox.onchange = () => {
                syncCheckboxes();
                updatePreview();
            };
        }
        if (maskBlankCheckbox) {
            maskBlankCheckbox.onchange = () => {
                if (maskBlankCheckbox.checked && excludeCheckbox) excludeCheckbox.checked = false;
                updatePreview();
            };
        }
        if (excludeCheckbox) {
            excludeCheckbox.onchange = () => {
                if (excludeCheckbox.checked && maskBlankCheckbox) maskBlankCheckbox.checked = false;
                updatePreview();
            };
        }

        syncCheckboxes();

        modeButtons.forEach(btn => {
            (btn as HTMLElement).onclick = () => {
                modeButtons.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                currentMode = (btn as HTMLElement).dataset.mode!;
                updatePreview();
            };
        });

        const close = () => overlay.classList.remove('active');
        if (closeBtn) closeBtn.onclick = close;
        if (cancelBtn) cancelBtn.onclick = close;

        const doExport = async (action: string) => {
            const currentMasked = maskCheckbox?.checked ?? isMasked;
            const targetOs = osSelect?.value || 'windows';
            const winCmd = winCmdSelect?.value || 'set';

            let extra = '';
            if (currentMode === 'github') {
                extra = (document.getElementById('github-repo-input') as HTMLInputElement)?.value || '';
            } else if (currentMode === 'appsettings') {
                const envInput = document.getElementById('appsettings-env-input') as HTMLInputElement;
                const env = envInput?.value || '';
                const includePrefix = (document.getElementById('appsettings-include-prefix') as HTMLInputElement)?.checked;
                extra = `${env}|${includePrefix}`;

                // Persistent addition of new environment
                if (env) {
                    const envs = await window.electronAPI.getEnvironments();
                    if (!envs.includes(env)) {
                        envs.push(env);
                        await window.electronAPI.saveEnvironments(envs);
                    }
                }
            } else {
                // For standard export, pass OS and CMD info
                extra = `${targetOs}|${winCmd}`;
            }

            const currentExclude = excludeCheckbox?.checked ?? false;
            const currentBlank = maskBlankCheckbox?.checked ?? false;
            const currentStripPrefix = stripPrefixCheckbox?.checked ?? false;
            const res = await (window as any).electronAPI.exportEnvVars(vars, 'script', currentMasked, currentMode, extra, action, currentExclude, currentBlank, currentStripPrefix);
            if (res.success) {
                if (action === 'save') showToast('Exported successfully');
                close();
            } else if (res.error !== 'Cancelled' && res.error !== 'cancelled') {
                showToast(res.error || 'Failed to export', 'error');
            }
        };

        if (saveBtn) saveBtn.onclick = () => doExport('save');

        const browserBtn = $('export-action-browser');
        if (browserBtn) {
            browserBtn.onclick = () => doExport('browser');
        }

        const editorBtn = $('export-action-editor');
        if (editorBtn) {
            editorBtn.onclick = () => doExport('editor');
        }

        updatePreview();
        overlay.classList.add('active');
    }

    private initializeDraggables() {
        // Query headers to find headers
        const headers = document.querySelectorAll('.modal-header');
        headers.forEach((header: any) => {
            const modal = header.closest('.modal') as HTMLElement;
            if (modal) {
                this.makeDraggable(modal, header as HTMLElement);
                this.makeResizable(modal);
            }
        });
    }

    private makeDraggable(modal: HTMLElement, header: HTMLElement) {
        header.style.cursor = 'move';
        header.onmousedown = (e: MouseEvent) => {
            // Don't drag if clicking buttons, inputs, etc.
            const target = e.target as HTMLElement;
            if (target.tagName === 'BUTTON' || target.tagName === 'INPUT' || target.tagName === 'A' || target.tagName === 'TEXTAREA') return;
            if (target.closest('.modal-close') || target.closest('.close-btn') || target.closest('.btn-icon')) return;

            e.preventDefault();
            // get mouse cursor position at startup
            let pos3 = e.clientX;
            let pos4 = e.clientY;

            // To make dragging smooth and avoid centering issues, we switch to fixed positioning
            const rect = modal.getBoundingClientRect();
            modal.style.position = 'fixed';
            modal.style.margin = '0';
            modal.style.transform = 'none';
            modal.style.top = rect.top + 'px';
            modal.style.left = rect.left + 'px';

            const elementDrag = (ev: MouseEvent) => {
                ev.preventDefault();
                // calculate the new cursor position
                const pos1 = pos3 - ev.clientX;
                const pos2 = pos4 - ev.clientY;
                pos3 = ev.clientX;
                pos4 = ev.clientY;
                // set the element's new position
                modal.style.top = (modal.offsetTop - pos2) + "px";
                modal.style.left = (modal.offsetLeft - pos1) + "px";
            };

            const closeDragElement = () => {
                document.removeEventListener('mouseup', closeDragElement);
                document.removeEventListener('mousemove', elementDrag);
            };

            document.addEventListener('mouseup', closeDragElement);
            document.addEventListener('mousemove', elementDrag);
        };
    }

    private makeResizable(modal: HTMLElement) {
        const directions = ['n', 'e', 's', 'w', 'ne', 'se', 'sw', 'nw'];
        directions.forEach(dir => {
            const resizer = document.createElement('div');
            resizer.className = `resizer resizer-${dir}`;
            modal.appendChild(resizer);

            resizer.onmousedown = (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();

                const startX = e.clientX;
                const startY = e.clientY;
                const startWidth = modal.offsetWidth;
                const startHeight = modal.offsetHeight;

                // Switch to fixed if not already (important for top/left changes)
                const startRect = modal.getBoundingClientRect();
                modal.style.position = 'fixed';
                modal.style.top = startRect.top + 'px';
                modal.style.left = startRect.left + 'px';
                modal.style.margin = '0';
                modal.style.transform = 'none';

                // Capture initial top/left after switching to fixed
                const startTop = modal.offsetTop;
                const startLeft = modal.offsetLeft;

                const resize = (ev: MouseEvent) => {
                    const diffX = ev.clientX - startX;
                    const diffY = ev.clientY - startY;

                    if (dir.includes('e')) {
                        modal.style.width = Math.max(320, startWidth + diffX) + 'px';
                    }
                    if (dir.includes('s')) {
                        modal.style.height = Math.max(200, startHeight + diffY) + 'px';
                    }
                    if (dir.includes('w')) {
                        const newWidth = Math.max(320, startWidth - diffX);
                        if (newWidth > 320 || diffX < 0) {
                            modal.style.width = newWidth + 'px';
                            modal.style.left = (startLeft + (startWidth - newWidth)) + 'px';
                        }
                    }
                    if (dir.includes('n')) {
                        const newHeight = Math.max(200, startHeight - diffY);
                        if (newHeight > 200 || diffY < 0) {
                            modal.style.height = newHeight + 'px';
                            modal.style.top = (startTop + (startHeight - newHeight)) + 'px';
                        }
                    }
                };

                const stopResize = () => {
                    document.removeEventListener('mousemove', resize);
                    document.removeEventListener('mouseup', stopResize);
                };

                document.addEventListener('mousemove', resize);
                document.addEventListener('mouseup', stopResize);
            };
        });
    }
}

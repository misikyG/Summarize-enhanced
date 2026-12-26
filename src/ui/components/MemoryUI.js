/**
 * Memory UI Component
 * 總結功能的 UI 管理
 * 僅支援 ST 共用 API 連線檔
 */

import { updateWorldInfoList as updateSillyTavernWorldInfoList, loadWorldInfo } from '../../../../../../world-info.js';
import { getContext, extension_settings } from '../../../../../../extensions.js';
import { chat_metadata, saveMetadata, substituteParamsExtended } from '../../../../../../../script.js';
import { getMessages } from '../../utils/chatUtils.js';
import { extractTagContent } from '../../utils/tagExtractor.js';
import { applyRegexExclusionRules } from '../../utils/contentFilter.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import {
    COMPRESS_CONTENT_MACRO_KEY,
    buildCompressContent,
    composeCompressPrompt,
    mergeFloorRanges,
    pruneItemsForBranch,
    sortItemsByOrder,
} from '../../utils/summaryBinding.js';
import {
    createDefaultMemorySettings,
    mapLegacyDetailLevelToWordCount,
    normalizePastSummariesLimit,
    normalizeSummaryLanguage,
    normalizeSummaryWordCount,
    normalizeWorldBookInsertionDepth,
    normalizeWorldBookInsertionPosition,
    normalizeWorldBookInsertionRole,
    sanitizeSummaryFormat,
} from '../../core/memory/memoryDefaults.js';
import {
    INDEPENDENT_MEMORY_MODE,
    INDEPENDENT_MEMORY_POSITION,
    createDefaultIndependentMemorySettings,
    normalizeIndependentMemorySettings,
    normalizeIndependentMemoryMode,
    normalizeIndependentMemoryPosition,
    normalizeIndependentMemoryRole,
    normalizeIndependentMemoryDepth,
    normalizeIndependentMemoryPrefix,
    normalizeCompressPrompt,
    DEFAULT_COMPRESS_PROMPT,
    normalizeMemoryBankListDisplayLimit,
    MEMORY_BANK_SORT_FIELD,
    MEMORY_BANK_SORT_DIRECTION,
    parseKeywordsInput,
    formatKeywordsForInput,
} from '../../core/memory/independentMemoryDefaults.js';
import { getSummaryLanguageOptions, getSummaryUiLocale, tSummary, applyDomI18n } from '../i18n/summaryI18n.js';

const defaultMemorySettings = createDefaultMemorySettings();
const MAX_SCOPED_CACHE_ITEMS = 120;
const SUMMARY_HISTORY_MAX_ITEMS = 100;
const SUMMARY_HISTORY_TEXT_MAX_LENGTH = 12000;
const DEFAULT_AUTO_SUMMARIZE_INTERVAL = 10;
const DEFAULT_AUTO_SUMMARIZE_COUNT = 10;

function toLengthHint(wordCount) {
    // 支援範圍格式，直接回傳字串
    const normalized = normalizeSummaryWordCount(wordCount);
    return String(normalized);
}

// 注意：不可寫成 Number.isFinite(Number(value))，Number(null) 會變成 0（仍是有限數字），
// 導致刻意設為 null 的欄位（如 vectorHash/displayOrder）在下一次正規化時被誤轉成 0。
function toFiniteNumber(value, fallback = null) {
    return Number.isFinite(value) ? value : fallback;
}

const CHAT_META_REFERENCE_WORLD_BOOK_KEY = 'referenceWorldBookSelection';
const CHAT_META_SPECIFIED_WORLD_BOOK_KEY = 'specifiedWorldBookSelection';
const CHAT_META_SUMMARY_HISTORY_KEY = 'summaryHistory';
const CHAT_META_LAST_SUMMARIZED_FLOOR_KEY = 'lastSummarizedFloor';
const CHAT_META_SUMMARY_ORDER_MIGRATED_KEY = 'summaryHistoryOrderMigrated';
const CHAT_META_BRANCH_BINDING_KEY = 'branchBindingApplied';
const SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY = 'scopedWorldBookSettingsByChat';
const SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY = 'scopedReferenceWorldBookSettingsByChat';
const SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY = 'scopedSpecifiedWorldBookByChat';
const SCOPED_SUMMARY_HISTORY_CACHE_KEY = 'scopedSummaryHistoryByChat';
const SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY = 'scopedLastSummarizedFloorByChat';
const SCOPED_SUMMARY_ORDER_MIGRATED_CACHE_KEY = 'scopedSummaryHistoryOrderMigratedByChat';


export class MemoryUI {
    constructor(dependencies = {}) {
        this.memoryService = dependencies.memoryService;
        this.independentMemoryService = dependencies.independentMemoryService;
        this.toastr = dependencies.toastr;
        this.eventBus = dependencies.eventBus;
        this.getContext = dependencies.getContext;
        this.settings = dependencies.settings;
        this.saveSettingsDebounced = dependencies.saveSettingsDebounced;
        this.eventSource = dependencies.eventSource;
        this.event_types = dependencies.event_types;
        this.refreshSwipeButtons = dependencies.refreshSwipeButtons;
        this.initialized = false;

        // UI state
        this.isProcessing = false;
        this.isAutoSummarizing = false;
        this.isCreatingWorldBook = false;
        this.worldBookCreationQueue = Promise.resolve();
        this.referenceWorldBookData = null;
        this.runtimeListeners = [];
        this.summaryPauseLockDepth = 0;
        this.chatInputDisabledState = null;
        this.outputTokenRequestVersion = 0;
        this.lastOutputTokenCount = null;
        this.summaryHistoryTokenCountCache = new Map();
        this.metadataPersistPromise = Promise.resolve();
        this.metadataPersistGeneration = 0;
    }

    async init() {
        if (this.initialized) return;
        this.initialized = true;

        this.migrateLegacyMemorySettings();
        this.migrateLegacyIndependentMemoryEntries();
        this.applyLocalizedStaticTexts();
        this.cleanupStaleScopedWorldBookSettingsCache();
        await this.loadApiConfig();
        await this.applyChatScopedWorldBookSettings();
        this.bindEventListeners();
        this.subscribeToEvents();
        this.initializeChatFloorMonitor();
        this.bindRuntimeEvents();
        this.updateSummaryHistoryCounter();
        this.updateApiRuntimeHint();
    }

    migrateLegacyMemorySettings() {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
            return;
        }

        const memory = this.settings.memory;

        memory.summaryWordCount = normalizeSummaryWordCount(
            memory.summaryWordCount,
            mapLegacyDetailLevelToWordCount(memory.detailLevel),
        );
        memory.summaryLanguage = normalizeSummaryLanguage(
            memory.summaryLanguage,
            defaultMemorySettings.summaryLanguage,
        );
        memory.includePastSummaries = memory.includePastSummaries !== false;
        memory.pastSummariesLimit = normalizePastSummariesLimit(
            memory.pastSummariesLimit,
            defaultMemorySettings.pastSummariesLimit,
        );
        memory.worldBookInsertionPosition = normalizeWorldBookInsertionPosition(
            memory.worldBookInsertionPosition,
            defaultMemorySettings.worldBookInsertionPosition,
        );
        memory.worldBookInsertionRole = normalizeWorldBookInsertionRole(
            memory.worldBookInsertionRole,
            defaultMemorySettings.worldBookInsertionRole,
        );
        memory.worldBookInsertionDepth = normalizeWorldBookInsertionDepth(
            memory.worldBookInsertionDepth,
            defaultMemorySettings.worldBookInsertionDepth,
        );
        memory.worldBookExcludeRecursion = !!memory.worldBookExcludeRecursion;
        memory.worldBookPreventRecursion = !!memory.worldBookPreventRecursion;
        memory.summaryFormat = sanitizeSummaryFormat(memory.summaryFormat, defaultMemorySettings.summaryFormat);

        if (!memory.autoSummarize || typeof memory.autoSummarize !== 'object' || Array.isArray(memory.autoSummarize)) {
            memory.autoSummarize = { ...defaultMemorySettings.autoSummarize };
        } else {
            memory.autoSummarize.enabled = !!memory.autoSummarize.enabled;
            memory.autoSummarize.interval = Math.max(1, Number.parseInt(memory.autoSummarize.interval, 10) || 10);
            memory.autoSummarize.messageCount = Math.max(1, Number.parseInt(memory.autoSummarize.messageCount, 10) || 10);
            memory.autoSummarize.retainFloors = Math.max(0, Number.parseInt(memory.autoSummarize.retainFloors, 10) || 0);
            memory.autoSummarize.lastSummarizedFloor = Number.isInteger(memory.autoSummarize.lastSummarizedFloor)
                ? memory.autoSummarize.lastSummarizedFloor
                : 0;
        }

        if (!memory.scopedWorldBookSettingsByChat || typeof memory.scopedWorldBookSettingsByChat !== 'object' || Array.isArray(memory.scopedWorldBookSettingsByChat)) {
            memory.scopedWorldBookSettingsByChat = {};
        }

        if (!memory.scopedReferenceWorldBookSettingsByChat || typeof memory.scopedReferenceWorldBookSettingsByChat !== 'object' || Array.isArray(memory.scopedReferenceWorldBookSettingsByChat)) {
            memory.scopedReferenceWorldBookSettingsByChat = {};
        }

        if (!memory.scopedSpecifiedWorldBookByChat || typeof memory.scopedSpecifiedWorldBookByChat !== 'object' || Array.isArray(memory.scopedSpecifiedWorldBookByChat)) {
            memory.scopedSpecifiedWorldBookByChat = {};
        }

        if (!memory.scopedSummaryHistoryByChat || typeof memory.scopedSummaryHistoryByChat !== 'object' || Array.isArray(memory.scopedSummaryHistoryByChat)) {
            memory.scopedSummaryHistoryByChat = {};
        }

        if (!memory.scopedLastSummarizedFloorByChat || typeof memory.scopedLastSummarizedFloorByChat !== 'object' || Array.isArray(memory.scopedLastSummarizedFloorByChat)) {
            memory.scopedLastSummarizedFloorByChat = {};
        }

        if (!memory.independentMemory || typeof memory.independentMemory !== 'object' || Array.isArray(memory.independentMemory)) {
            memory.independentMemory = createDefaultIndependentMemorySettings();
        } else {
            memory.independentMemory = normalizeIndependentMemorySettings(memory.independentMemory);
        }
    }

    getMemoryBankConfig() {
        if (!this.settings.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }
        if (!this.settings.memory.independentMemory || typeof this.settings.memory.independentMemory !== 'object') {
            this.settings.memory.independentMemory = createDefaultIndependentMemorySettings();
        }
        return this.settings.memory.independentMemory;
    }

    persistMemoryBankConfig() {
        const context = this.getContext ? this.getContext() : getContext();
        if (context?.extensionSettings?.summarize_enhanced?.memory) {
            context.extensionSettings.summarize_enhanced.memory.independentMemory = JSON.parse(JSON.stringify(this.getMemoryBankConfig()));
        }
        this.saveSettingsDebounced?.();
    }

    /** 依「建立條目規則」select 的深度欄位是否顯示（僅注入位置為 depth 時顯示）。 */
    updateMemoryBankDepthVisibility() {
        const positionRaw = String($('#memory_bank_position').val() || INDEPENDENT_MEMORY_POSITION.AFTER_MAIN);
        $('#memory_bank_depth_settings').toggle(positionRaw.startsWith(INDEPENDENT_MEMORY_POSITION.DEPTH));
    }

    /** 將「啟用記憶庫注入」與「建立條目規則」設定載入設定面板表單。 */
    loadMemoryBankConfigIntoForm() {
        const cfg = this.getMemoryBankConfig();
        const positionValue = cfg.position === INDEPENDENT_MEMORY_POSITION.DEPTH
            ? `${INDEPENDENT_MEMORY_POSITION.DEPTH}:${cfg.role}`
            : cfg.position;

        $('#memory_indep_auto_add').prop('checked', !!cfg.enabled);
        $('#memory_bank_position').val(positionValue);
        $('#memory_bank_depth').val(cfg.depth);
        $('#memory_bank_prefix').val(cfg.prefix || '');
        $('#memory_compress_prompt').val(normalizeCompressPrompt(cfg.compressPrompt));
        $('#memory_bank_create_primary_keyword').prop('checked', !!cfg.createPrimaryKeyword);
        $('#memory_bank_primary_keyword').val(cfg.primaryKeyword || '');
        $('#memory_bank_entry_state').val(cfg.entryState || INDEPENDENT_MEMORY_MODE.CONSTANT);
        $('#memory_bank_entry_rule_settings').toggle(!!cfg.enabled);
        $('#memory_bank_prefix_details').toggle(!!cfg.enabled);
        this.updateMemoryBankDepthVisibility();
    }

    /**
     * 舊版「獨立記憶庫」將條目獨立儲存於 chat_metadata.independentMemoryEntries，
     * 現已與「過往總結」合併為同一份 summaryHistory；此處做一次性搬移，避免舊測試資料遺失。
     */
    migrateLegacyIndependentMemoryEntries() {
        const legacyRaw = chat_metadata?.extensions?.summarize_enhanced?.independentMemoryEntries;
        if (legacyRaw === undefined) {
            return;
        }

        if (!Array.isArray(legacyRaw) || legacyRaw.length === 0) {
            this.removeFromChatMetadata('independentMemoryEntries');
            this.queueChatMetadataPersist();
            return;
        }

        try {
            const history = this.getSummaryHistory();
            const maxOrder = history.reduce((max, item) => Math.max(max, item.order || 0), 0);
            const now = Date.now();

            const migratedItems = legacyRaw.map((legacyEntry, index) => ({
                id: `migrated_${now}_${index}_${Math.random().toString(36).slice(2, 6)}`,
                text: String(legacyEntry?.content || '').trim() || ' ',
                floorRange: Number.isInteger(legacyEntry?.floorRange?.start) && Number.isInteger(legacyEntry?.floorRange?.end)
                    ? { start: legacyEntry.floorRange.start, end: legacyEntry.floorRange.end }
                    : null,
                included: legacyEntry?.enabled !== false,
                bankEnabled: legacyEntry?.enabled !== false,
                mode: normalizeIndependentMemoryMode(legacyEntry?.mode),
                keywords: Array.isArray(legacyEntry?.keywords) ? legacyEntry.keywords.map(k => String(k || '').trim()).filter(Boolean) : [],
                caseSensitive: !!legacyEntry?.caseSensitive,
                matchWholeWords: !!legacyEntry?.matchWholeWords,
                vectorHash: null,
                order: maxOrder + index + 1,
                triggerChance: 100,
                displayOrder: null,
                collapsed: false,
                createdAt: toFiniteNumber(legacyEntry?.createdAt, now + index),
                updatedAt: toFiniteNumber(legacyEntry?.updatedAt, now + index),
            }));

            this.saveSummaryHistory([...history, ...migratedItems]);
            this.removeFromChatMetadata('independentMemoryEntries');
            this.queueChatMetadataPersist();
        } catch (error) {
            console.warn('[MemoryUI] 搬移舊版獨立記憶庫條目失敗:', error);
        }
    }

    applyLocalizedStaticTexts() {
        applyDomI18n(document);
        $('#memory_available_macros_title').text(tSummary('macrosTitle'));
        $('#memory_macro_chat_messages').text(tSummary('macroChatMessages'));
        $('#memory_macro_persona').text(tSummary('macroPersona'));
        $('#memory_macro_description').text(tSummary('macroDescription'));
        $('#memory_macro_worldbook').text(tSummary('macroWorldbook'));
        $('#memory_macro_summaries').text(tSummary('macroSummaries'));
        $('#memory_macro_length').text(tSummary('macroLength'));
        $('#memory_macro_language').text(tSummary('macroLanguage'));
        $('#memory_macro_if_hint').text(tSummary('macroIfHint'));
        $('#memory_macro_independent_memory').text(tSummary('macroIndependentMemory'));
        $('#memory_summary_language_label').text(tSummary('summaryLanguageLabel'));
        $('#memory_summary_language_hint').text(tSummary('summaryLanguageHint'));
        this.renderSummaryLanguageOptions();
        this.setOutputTokenCountDisplay(this.lastOutputTokenCount);
        this.updateSummaryHistoryCounter();
    }

    renderSummaryLanguageOptions(preferredValue = null) {
        const $select = $('#memory_summary_language');
        if ($select.length === 0) {
            return;
        }

        const fallbackValue = normalizeSummaryLanguage(
            this.settings?.memory?.summaryLanguage,
            defaultMemorySettings.summaryLanguage,
        );
        const targetValue = normalizeSummaryLanguage(
            preferredValue ?? $select.val() ?? fallbackValue,
            fallbackValue,
        );

        const options = getSummaryLanguageOptions();
        $select.empty();
        for (const option of options) {
            const $option = $('<option></option>')
                .val(option.value)
                .text(option.label);
            $select.append($option);
        }

        $select.val(targetValue);
        if ($select.val() !== targetValue) {
            $select.val(defaultMemorySettings.summaryLanguage);
        }
    }

    bindRuntimeEvents() {
        if (!this.eventSource || !this.event_types || typeof this.eventSource.on !== 'function') {
            return;
        }

        const autoSummarizeHandler = () => this.checkAutoSummarize();
        const chatChangedHandler = () => {
            this.invalidatePendingChatMetadataPersist();
            this.migrateLegacyIndependentMemoryEntries();
            this.adoptBranchSummaryHistory();
            this.updateChatFloorCount();
            this.updateAutoSummarizeStatus();
            this.updateSummaryHistoryCounter();
            this.applyChatScopedWorldBookSettings().catch(error => {
                console.error('[MemoryUI] 套用聊天作用域世界書設定失敗:', error);
            });
        };
        const chatDeletedHandler = (chatId) => {
            this.invalidatePendingChatMetadataPersist();
            this.handleChatDeleted(chatId);
        };
        const chatCreatedHandler = () => {
            this.resetInheritedBranchState().catch(error => {
                console.error('[MemoryUI] 重設分支聊天暫存狀態失敗:', error);
            });
        };

        const bindings = [
            [this.event_types.MESSAGE_RECEIVED, autoSummarizeHandler],
            [this.event_types.MESSAGE_SENT, autoSummarizeHandler],
            [this.event_types.MESSAGE_SWIPED, autoSummarizeHandler],
            [this.event_types.CHAT_CHANGED, chatChangedHandler],
            [this.event_types.CHAT_CREATED, chatCreatedHandler],
            [this.event_types.CHAT_DELETED, chatDeletedHandler],
        ];

        for (const [eventName, handler] of bindings) {
            if (!eventName) {
                continue;
            }

            this.eventSource.on(eventName, handler);
            this.runtimeListeners.push([eventName, handler]);
        }
    }

    // ===== 聊天元數據操作 =====

    saveToChatMetadata(key, value) {
        if (!chat_metadata) return;
        if (!chat_metadata.extensions) chat_metadata.extensions = {};
        if (!chat_metadata.extensions.summarize_enhanced) chat_metadata.extensions.summarize_enhanced = {};
        chat_metadata.extensions.summarize_enhanced[key] = value;
    }

    removeFromChatMetadata(key) {
        if (!chat_metadata?.extensions?.summarize_enhanced) return;
        if (!Object.prototype.hasOwnProperty.call(chat_metadata.extensions.summarize_enhanced, key)) return;
        delete chat_metadata.extensions.summarize_enhanced[key];
    }

    removeFromChatMetadataMany(keys = []) {
        if (!chat_metadata?.extensions?.summarize_enhanced || !Array.isArray(keys) || keys.length === 0) {
            return false;
        }

        let changed = false;
        for (const key of keys) {
            if (!Object.prototype.hasOwnProperty.call(chat_metadata.extensions.summarize_enhanced, key)) {
                continue;
            }

            delete chat_metadata.extensions.summarize_enhanced[key];
            changed = true;
        }

        if (changed) {
            this.queueChatMetadataPersist();
        }

        return changed;
    }

    getFromChatMetadata(key) {
        if (!chat_metadata) return undefined;
        return chat_metadata?.extensions?.summarize_enhanced?.[key];
    }

    getActiveChatMetadataSnapshot() {
        const context = this.getContext ? this.getContext() : getContext();
        const descriptor = this.buildWorldBookScopeDescriptor(context);

        return {
            scopeKey: this.buildWorldBookScopeCacheKey(descriptor),
            chatId: this.normalizeChatId(context?.chatId || context?.getCurrentChatId?.()),
            chatLength: Array.isArray(context?.chat) ? context.chat.length : 0,
        };
    }

    invalidatePendingChatMetadataPersist() {
        this.metadataPersistGeneration += 1;
    }

    canPersistChatMetadata(snapshot = null) {
        const current = this.getActiveChatMetadataSnapshot();
        const target = snapshot || current;

        if (!target?.scopeKey || !target?.chatId) {
            return false;
        }

        if (!current.scopeKey || !current.chatId) {
            return false;
        }

        if (current.scopeKey !== target.scopeKey || current.chatId !== target.chatId) {
            return false;
        }

        return Number.isInteger(current.chatLength) && current.chatLength > 0;
    }

    queueChatMetadataPersist() {
        if (typeof saveMetadata !== 'function') {
            return;
        }

        const snapshot = this.getActiveChatMetadataSnapshot();
        const generation = this.metadataPersistGeneration;

        if (!snapshot.scopeKey || !snapshot.chatId) {
            return;
        }

        this.metadataPersistPromise = this.metadataPersistPromise
            .catch(() => { })
            .then(async () => {
                if (generation !== this.metadataPersistGeneration) {
                    return;
                }

                if (!this.canPersistChatMetadata(snapshot)) {
                    return;
                }

                try {
                    await saveMetadata();
                } catch (error) {
                    console.warn('[MemoryUI] 儲存聊天 metadata 失敗:', error);
                }
            });
    }

    getLastSummarizedFloor() {
        const scopedValue = this.getScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
        const metadataRawValue = this.getFromChatMetadata(CHAT_META_LAST_SUMMARIZED_FLOOR_KEY);

        if (metadataRawValue === null) {
            if (Number.isInteger(scopedValue)) {
                this.removeScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
            }
            return null;
        }

        const metadataExists = metadataRawValue !== undefined;
        const metadataCandidate = metadataRawValue === '' ? Number.NaN : Number(metadataRawValue);
        const metadataValue = Number.isInteger(metadataCandidate) ? metadataCandidate : null;

        if (metadataExists && Number.isInteger(metadataValue)) {
            if (!Number.isInteger(scopedValue) || scopedValue !== metadataValue) {
                this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, metadataValue);
            }
            return metadataValue;
        }

        if (metadataExists) {
            if (Number.isInteger(scopedValue)) {
                this.removeScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
            }
            return null;
        }

        return Number.isInteger(scopedValue) ? scopedValue : null;
    }

    setLastSummarizedFloor(value) {
        if (!Number.isInteger(value)) {
            this.clearLastSummarizedFloor();
            return;
        }

        this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, value);
        this.saveToChatMetadata(CHAT_META_LAST_SUMMARIZED_FLOOR_KEY, value);
        this.queueChatMetadataPersist();
    }

    clearLastSummarizedFloor() {
        this.removeScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
        this.saveToChatMetadata(CHAT_META_LAST_SUMMARIZED_FLOOR_KEY, null);
        this.queueChatMetadataPersist();
    }

    removeCurrentScopedSummaryHistory() {
        this.removeScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY);
        this.saveToChatMetadata(CHAT_META_SUMMARY_HISTORY_KEY, []);
        this.queueChatMetadataPersist();
    }

    isSummaryHistoryOrderMigrated() {
        return !!(
            this.getScopedChatStateValue(SCOPED_SUMMARY_ORDER_MIGRATED_CACHE_KEY)
            || this.getFromChatMetadata(CHAT_META_SUMMARY_ORDER_MIGRATED_KEY)
        );
    }

    markSummaryHistoryOrderMigrated() {
        this.setScopedChatStateValue(SCOPED_SUMMARY_ORDER_MIGRATED_CACHE_KEY, true);
        this.saveToChatMetadata(CHAT_META_SUMMARY_ORDER_MIGRATED_KEY, true);
        this.queueChatMetadataPersist();
    }

    /**
     * 防止舊資料的「順序」因新制度而顯得雜亂：第一次開啟記憶庫功能時，若多數條目仍停留在預設順序值（代表使用者從未手動調整過），
     * 則依樓層範圍（訊息序號）由小到大重新編號順序，樓層越低（越早）優先權越高；沒有樓層範圍的條目（如手動新增的記憶庫條目）排在最後。
     * 僅執行一次（以每聊天旗標記錄），且僅在偵測到「未經調整的舊資料」時才會改動順序，避免覆蓋使用者已手動設定的順序。
     */
    maybeMigrateLegacySummaryHistoryOrder() {
        if (this.isSummaryHistoryOrderMigrated()) {
            return;
        }

        const history = this.getSummaryHistory();
        this.markSummaryHistoryOrderMigrated();

        if (history.length < 2) {
            return;
        }

        const defaultOrderCount = history.filter(item => Number(item.order) === 100).length;
        if (defaultOrderCount < 2) {
            return;
        }

        const sorted = history.slice().sort((a, b) => {
            const aFloor = Number.isInteger(a?.floorRange?.start) ? a.floorRange.start : Number.POSITIVE_INFINITY;
            const bFloor = Number.isInteger(b?.floorRange?.start) ? b.floorRange.start : Number.POSITIVE_INFINITY;
            if (aFloor !== bFloor) {
                return aFloor - bFloor;
            }
            return (a.createdAt || 0) - (b.createdAt || 0);
        });

        sorted.forEach((item, index) => { item.order = 100 + index; });
        this.saveSummaryHistory(sorted);
    }

    async resetInheritedBranchState() {
        const extensionMetadata = chat_metadata?.extensions?.summarize_enhanced;
        if (!extensionMetadata || typeof extensionMetadata !== 'object') {
            return;
        }

        const inheritedKeys = [
            CHAT_META_SUMMARY_HISTORY_KEY,
            CHAT_META_SPECIFIED_WORLD_BOOK_KEY,
            CHAT_META_LAST_SUMMARIZED_FLOOR_KEY,
        ];
        const hasInheritedState = inheritedKeys.some(key => Object.prototype.hasOwnProperty.call(extensionMetadata, key));
        if (!hasInheritedState) {
            return;
        }

        this.removeCurrentScopedSummaryHistory();
        this.removeCurrentScopedSpecifiedWorldBookSelection();
        this.clearLastSummarizedFloor();
        await this.metadataPersistPromise;

        await this.applyChatScopedWorldBookSettings();
        this.updateAutoSummarizeStatus();
        this.updateSummaryHistoryCounter();
    }

    getScopedChatStateCache(cacheKey) {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        const cache = this.settings.memory?.[cacheKey];
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            this.settings.memory[cacheKey] = {};
        }

        return this.settings.memory[cacheKey];
    }

    getScopedChatStateValue(cacheKey) {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) {
            return undefined;
        }

        const cache = this.getScopedChatStateCache(cacheKey);
        return cache[key];
    }

    setScopedChatStateValue(cacheKey, value) {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) {
            return;
        }

        const cache = this.getScopedChatStateCache(cacheKey);
        cache[key] = value;
        this.saveSettingsDebounced?.();
    }

    removeScopedChatStateValue(cacheKey) {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) {
            return;
        }

        const cache = this.getScopedChatStateCache(cacheKey);
        if (!Object.prototype.hasOwnProperty.call(cache, key)) {
            return;
        }

        delete cache[key];
        this.saveSettingsDebounced?.();
    }

    normalizeSummaryHistoryItem(item = {}, fallbackId = '') {
        const text = String(item?.text || '').trim();
        // 過往總結勾選（included）與記憶庫注入（bankEnabled）為同一個狀態
        const included = item?.included !== false;
        if (!text && !included) {
            return null;
        }

        const normalizedText = text.length > SUMMARY_HISTORY_TEXT_MAX_LENGTH
            ? text.slice(0, SUMMARY_HISTORY_TEXT_MAX_LENGTH)
            : text;
        const displayName = String(item?.displayName || '').trim().slice(0, 60);

        const range = item?.floorRange;
        const hasValidRange = Number.isInteger(range?.start) && Number.isInteger(range?.end);
        const now = Date.now();
        const createdAt = toFiniteNumber(item?.createdAt, now);
        const updatedAt = toFiniteNumber(item?.updatedAt, createdAt);

        return {
            id: String(item?.id || fallbackId || `summary_${now}_${Math.random().toString(36).slice(2, 8)}`),
            text: normalizedText,
            displayName,
            floorRange: hasValidRange ? { start: range.start, end: range.end } : null,
            included,
            bankEnabled: included,
            mode: normalizeIndependentMemoryMode(item?.mode),
            keywords: Array.isArray(item?.keywords)
                ? item.keywords.map(keyword => String(keyword || '').trim()).filter(Boolean)
                : [],
            caseSensitive: !!item?.caseSensitive,
            matchWholeWords: !!item?.matchWholeWords,
            vectorHash: toFiniteNumber(item?.vectorHash, null),
            order: toFiniteNumber(item?.order, 100),
            triggerChance: Math.min(100, Math.max(0, toFiniteNumber(item?.triggerChance, 100))),
            // 手動拖曳排序的視覺順序（僅影響彈窗顯示，優先於排序按鈕，永不影響 order 注入順位），null 表示尚未手動排序過
            displayOrder: toFiniteNumber(item?.displayOrder, null),
            // 條目收合狀態（純視覺，即時持久化，避免重開後全部展開）
            collapsed: !!item?.collapsed,
            createdAt,
            updatedAt,
        };
    }

    normalizeSummaryHistoryList(items = [], prefix = 'summary') {
        if (!Array.isArray(items)) {
            return [];
        }

        return items
            .map((item, index) => this.normalizeSummaryHistoryItem(item, `${prefix}_${index}`))
            .filter(Boolean);
    }

    getSummaryHistoryLatestTimestamp(items = []) {
        let latest = 0;

        for (const item of items) {
            const stamp = Number(item?.updatedAt ?? item?.createdAt ?? 0);
            if (Number.isFinite(stamp) && stamp > latest) {
                latest = stamp;
            }
        }

        return latest;
    }

    areSummaryHistoryListsEqual(left = [], right = []) {
        if (left.length !== right.length) {
            return false;
        }

        for (let index = 0; index < left.length; index += 1) {
            const leftItem = left[index] || {};
            const rightItem = right[index] || {};

            const leftRange = leftItem.floorRange;
            const rightRange = rightItem.floorRange;
            const leftStart = Number.isInteger(leftRange?.start) ? leftRange.start : null;
            const leftEnd = Number.isInteger(leftRange?.end) ? leftRange.end : null;
            const rightStart = Number.isInteger(rightRange?.start) ? rightRange.start : null;
            const rightEnd = Number.isInteger(rightRange?.end) ? rightRange.end : null;

            if (String(leftItem.id || '') !== String(rightItem.id || '')) {
                return false;
            }

            if (String(leftItem.text || '') !== String(rightItem.text || '')) {
                return false;
            }

            if (String(leftItem.displayName || '') !== String(rightItem.displayName || '')) {
                return false;
            }

            if ((leftItem.included !== false) !== (rightItem.included !== false)) {
                return false;
            }

            if (!!leftItem.bankEnabled !== !!rightItem.bankEnabled) {
                return false;
            }

            if (String(leftItem.mode || '') !== String(rightItem.mode || '')) {
                return false;
            }

            if (JSON.stringify(leftItem.keywords || []) !== JSON.stringify(rightItem.keywords || [])) {
                return false;
            }

            if (!!leftItem.caseSensitive !== !!rightItem.caseSensitive || !!leftItem.matchWholeWords !== !!rightItem.matchWholeWords) {
                return false;
            }

            if (Number(leftItem.vectorHash || 0) !== Number(rightItem.vectorHash || 0)) {
                return false;
            }

            if (Number(leftItem.order || 0) !== Number(rightItem.order || 0)) {
                return false;
            }

            if (Number(leftItem.triggerChance ?? 100) !== Number(rightItem.triggerChance ?? 100)) {
                return false;
            }

            const leftDisplayOrder = Number.isFinite(leftItem.displayOrder) ? leftItem.displayOrder : null;
            const rightDisplayOrder = Number.isFinite(rightItem.displayOrder) ? rightItem.displayOrder : null;
            if (leftDisplayOrder !== rightDisplayOrder) {
                return false;
            }

            if (!!leftItem.collapsed !== !!rightItem.collapsed) {
                return false;
            }

            if (leftStart !== rightStart || leftEnd !== rightEnd) {
                return false;
            }

            if (Number(leftItem.createdAt || 0) !== Number(rightItem.createdAt || 0)) {
                return false;
            }

            if (Number(leftItem.updatedAt || 0) !== Number(rightItem.updatedAt || 0)) {
                return false;
            }
        }

        return true;
    }

    getSummaryHistory() {
        const scopedValue = this.getScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY);
        const scopedHistory = this.normalizeSummaryHistoryList(scopedValue, 'scoped');

        const metadataValue = this.getFromChatMetadata(CHAT_META_SUMMARY_HISTORY_KEY);
        const metadataExists = metadataValue !== undefined;

        if (!metadataExists) {
            return scopedHistory;
        }

        const metadataHistory = Array.isArray(metadataValue)
            ? this.normalizeSummaryHistoryList(metadataValue, 'metadata')
            : [];
        const scopedExists = Array.isArray(scopedValue);

        let resolvedHistory = metadataHistory;
        if (metadataHistory.length > 0 && scopedHistory.length > 0) {
            const scopedLatest = this.getSummaryHistoryLatestTimestamp(scopedHistory);
            const metadataLatest = this.getSummaryHistoryLatestTimestamp(metadataHistory);
            if (scopedLatest > metadataLatest) {
                resolvedHistory = scopedHistory;
            }
        }

        if (!scopedExists || !this.areSummaryHistoryListsEqual(scopedHistory, resolvedHistory)) {
            this.setScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY, resolvedHistory);
        }

        return resolvedHistory;
    }

    saveSummaryHistory(items = []) {
        const normalizedItems = this.normalizeSummaryHistoryList(items, 'normalized')
            .slice(-SUMMARY_HISTORY_MAX_ITEMS);

        this.setScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY, normalizedItems);
        this.saveToChatMetadata(CHAT_META_SUMMARY_HISTORY_KEY, normalizedItems);
        this.queueChatMetadataPersist();
        this.updateSummaryHistoryCounter(normalizedItems.length);
        return normalizedItems;
    }

    addSummaryHistoryItem(summaryText, floorRange = null) {
        const text = String(summaryText || '').trim();
        if (!text) {
            return null;
        }

        const now = Date.now();
        const normalizedFloorRange = Number.isInteger(floorRange?.start) && Number.isInteger(floorRange?.end)
            ? { start: floorRange.start, end: floorRange.end }
            : null;

        const history = this.getSummaryHistory();
        const maxOrder = history.reduce((max, item) => Math.max(max, item.order || 0), 0);
        const newItemId = `summary_${now}_${Math.random().toString(36).slice(2, 8)}`;
        history.push({
            id: newItemId,
            text,
            floorRange: normalizedFloorRange,
            included: true,
            bankEnabled: true,
            mode: INDEPENDENT_MEMORY_MODE.CONSTANT,
            keywords: [],
            caseSensitive: false,
            matchWholeWords: false,
            vectorHash: null,
            order: maxOrder + 1,
            triggerChance: 100,
            displayOrder: null,
            collapsed: false,
            createdAt: now,
            updatedAt: now,
        });

        const saved = this.saveSummaryHistory(history);
        return saved.find(item => item.id === newItemId) || null;
    }

    /**
     * 新增一筆記憶庫專用條目（無樓層範圍，預設同時納入過往總結參考與記憶庫注入）。
     */
    addMemoryBankEntry(content = '') {
        const now = Date.now();
        const history = this.getSummaryHistory();
        const maxOrder = history.reduce((max, item) => Math.max(max, item.order || 0), 0);
        const newItemId = `membank_${now}_${Math.random().toString(36).slice(2, 8)}`;

        history.push({
            id: newItemId,
            text: String(content || '').trim(),
            floorRange: null,
            included: true,
            bankEnabled: true,
            mode: INDEPENDENT_MEMORY_MODE.CONSTANT,
            keywords: [],
            caseSensitive: false,
            matchWholeWords: false,
            vectorHash: null,
            order: maxOrder + 1,
            triggerChance: 100,
            displayOrder: null,
            collapsed: false,
            createdAt: now,
            updatedAt: now,
        });

        const saved = this.saveSummaryHistory(history);
        return saved.find(item => item.id === newItemId) || null;
    }

    /**
     * 依「建立條目規則」解析主要關鍵字（支援 {{entry_name}} 巨集，留空則回退為樓層範圍名稱）。
     */
    resolveMemoryBankPrimaryKeywords(customKeyword, fallbackKeyword) {
        const value = String(customKeyword || '').trim();
        if (!value) {
            return [fallbackKeyword];
        }

        const parsed = value.replace(/{{\s*entry_name\s*}}/gi, fallbackKeyword);
        const parts = parseKeywordsInput(parsed);
        return parts.length > 0 ? parts : [fallbackKeyword];
    }

    /**
     * 總結完成後，若已啟用「啟用記憶庫注入」，將剛建立的過往總結條目依「建立條目規則」標記為記憶庫啟用。
     */
    applyMemoryBankAutoAdd(createdItem) {
        const config = this.getMemoryBankConfig();
        if (!config.enabled || !createdItem?.id) {
            return;
        }

        const history = this.getSummaryHistory();
        const index = history.findIndex(item => item.id === createdItem.id);
        if (index === -1) {
            return;
        }

        const mode = normalizeIndependentMemoryMode(config.entryState, INDEPENDENT_MEMORY_MODE.CONSTANT);
        const patch = { bankEnabled: true, mode, updatedAt: Date.now() };

        if (config.createPrimaryKeyword) {
            const fallbackKeyword = this.getSummaryHistoryFloorLabel(history[index]);
            patch.keywords = this.resolveMemoryBankPrimaryKeywords(config.primaryKeyword, fallbackKeyword);
        }

        history[index] = { ...history[index], ...patch };
        // 向量嵌入刻意延後到實際聊天時才進行（IndependentMemoryService 於查詢前會補同步），避免總結流程就觸發嵌入計費。
        this.saveSummaryHistory(history);
    }

    getIncludedSummaryHistoryItems() {
        return this.getSummaryHistory().filter(item => item.included !== false);
    }

    getPastSummariesLimit() {
        return normalizePastSummariesLimit(
            $('#memory_past_summaries_limit').val()
            ?? this.settings?.memory?.pastSummariesLimit
            ?? defaultMemorySettings.pastSummariesLimit,
            defaultMemorySettings.pastSummariesLimit,
        );
    }

    comparePastSummaryItemsForMacro(a = {}, b = {}) {
        const aOrder = Number.isFinite(Number(a?.order)) ? Number(a.order) : 100;
        const bOrder = Number.isFinite(Number(b?.order)) ? Number(b.order) : 100;
        if (aOrder !== bOrder) {
            return aOrder - bOrder;
        }

        const aStartFloor = Number.isInteger(a?.floorRange?.start) ? a.floorRange.start : null;
        const bStartFloor = Number.isInteger(b?.floorRange?.start) ? b.floorRange.start : null;

        if (Number.isInteger(aStartFloor) && Number.isInteger(bStartFloor) && aStartFloor !== bStartFloor) {
            return aStartFloor - bStartFloor;
        }

        if (Number.isInteger(aStartFloor) && !Number.isInteger(bStartFloor)) {
            return -1;
        }

        if (!Number.isInteger(aStartFloor) && Number.isInteger(bStartFloor)) {
            return 1;
        }

        const aTimestamp = Number(a?.updatedAt ?? a?.createdAt ?? 0);
        const bTimestamp = Number(b?.updatedAt ?? b?.createdAt ?? 0);
        const normalizedA = Number.isFinite(aTimestamp) ? aTimestamp : 0;
        const normalizedB = Number.isFinite(bTimestamp) ? bTimestamp : 0;

        return normalizedA - normalizedB;
    }

    getSelectedPastSummariesForMacro(items = null, limitOverride = null) {
        const sourceItems = Array.isArray(items) ? items : this.getIncludedSummaryHistoryItems();
        const resolvedLimit = normalizePastSummariesLimit(
            limitOverride ?? this.getPastSummariesLimit(),
            defaultMemorySettings.pastSummariesLimit,
        );
        const orderedItems = sourceItems
            .slice()
            .sort((a, b) => this.comparePastSummaryItemsForMacro(a, b));

        if (resolvedLimit === -1) {
            return orderedItems;
        }

        // 依「順序」由小到大排列後取最後 N 則（順序數字最高者優先）
        return orderedItems.slice(-resolvedLimit);
    }

    getSummaryHistoryFloorLabel(item = {}) {
        const range = item?.floorRange;
        if (!Number.isInteger(range?.start) || !Number.isInteger(range?.end)) {
            return tSummary('unmarkedMessageRange');
        }

        const from = range.start;
        const to = range.end;
        return from === to ? `#${from}` : `#${from}-#${to}`;
    }

    formatSummaryHistoryForMacro(items = null) {
        const sourceItems = Array.isArray(items) ? items : this.getIncludedSummaryHistoryItems();
        if (sourceItems.length === 0) {
            return '';
        }

        return sourceItems.map((item, index) => {
            return `${index + 1}\n${String(item.text || '').trim()}`;
        }).join('\n\n').trim();
    }

    updateSummaryHistoryCounter(count = null) {
        const historyItems = this.getSummaryHistory();
        const resolvedCount = Number.isInteger(count) ? count : historyItems.length;
        const checkedCount = historyItems.filter(item => item.included !== false).length;
        const counterText = `${tSummary('summaryHistoryCountLabel')}: ${resolvedCount} | ${tSummary('summaryHistoryCheckedLabel')}:${checkedCount}`;
        $('#memory_summary_history_count').text(counterText);
        $('#memory_indep_entry_count').text(counterText);
    }

    buildEmNote(key) {
        return $('<small style="color: var(--SmartThemeEmColor);"></small>').text(tSummary(key));
    }

    formatTokenCountText(tokenCount) {
        const normalized = Number.isInteger(tokenCount) && tokenCount >= 0 ? tokenCount : '-';
        return `${tSummary('tokenCountLabel')}:${normalized}`;
    }

    setOutputTokenCountDisplay(tokenCount) {
        this.lastOutputTokenCount = Number.isInteger(tokenCount) && tokenCount >= 0
            ? tokenCount
            : null;
        $('#memory_output_token_count').text(this.formatTokenCountText(this.lastOutputTokenCount));
    }

    async countTokensWithCurrentTokenizer(text = '') {
        const source = String(text ?? '').replace(/\r/gm, '').trim();
        if (!source) {
            return 0;
        }

        const context = this.getContext ? this.getContext() : getContext();
        const asyncCounter = typeof context?.getTokenCountAsync === 'function'
            ? context.getTokenCountAsync.bind(context)
            : null;
        const syncCounter = typeof context?.getTokenCount === 'function'
            ? context.getTokenCount.bind(context)
            : null;

        if (!asyncCounter && !syncCounter) {
            return null;
        }

        try {
            const rawCount = asyncCounter
                ? await asyncCounter(source, 0)
                : syncCounter(source, 0);
            const parsed = Number.parseInt(rawCount, 10);
            return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
        } catch {
            return null;
        }
    }

    async refreshOutputTokenCount(text = '') {
        const requestVersion = ++this.outputTokenRequestVersion;
        const source = String(text ?? '').trim();

        if (!source) {
            this.setOutputTokenCountDisplay(null);
            return;
        }

        const tokenCount = await this.countTokensWithCurrentTokenizer(source);
        if (requestVersion !== this.outputTokenRequestVersion) {
            return;
        }

        this.setOutputTokenCountDisplay(tokenCount);
    }

    getSummaryHistoryTokenCacheKey(item = {}) {
        const id = String(item?.id || '').trim();
        if (!id) {
            return '';
        }

        const stamp = Number(item?.updatedAt ?? item?.createdAt ?? 0);
        return `${id}:${Number.isFinite(stamp) ? stamp : 0}:${String(item?.text || '').length}`;
    }

    async getSummaryHistoryTokenCount(item = {}) {
        const cacheKey = this.getSummaryHistoryTokenCacheKey(item);
        if (!cacheKey) {
            return null;
        }

        if (this.summaryHistoryTokenCountCache.has(cacheKey)) {
            return this.summaryHistoryTokenCountCache.get(cacheKey);
        }

        const tokenCount = await this.countTokensWithCurrentTokenizer(String(item?.text || ''));
        if (tokenCount !== null) {
            this.summaryHistoryTokenCountCache.set(cacheKey, tokenCount);
        }
        return tokenCount;
    }

    formatTimestamp(timestamp) {
        const value = Number(timestamp);
        if (!Number.isFinite(value) || value <= 0) {
            return '';
        }

        try {
            const dateLocale = { 'zh-tw': 'zh-TW', 'zh-cn': 'zh-CN', ja: 'ja-JP' }[getSummaryUiLocale()] || 'en-US';
            return new Date(value).toLocaleString(dateLocale, { hour12: false });
        } catch {
            return new Date(value).toISOString();
        }
    }

    async showSummaryHistoryPopup() {
        this.maybeMigrateLegacySummaryHistoryOrder();
        let historyItems = this.getSummaryHistory();
        this.updateSummaryHistoryCounter(historyItems.length);

        const template = $(`
            <div class="summarize-summary-history-popup">
                <details class="summarize-summary-history-toolbar">
                    <summary class="summarize-summary-history-toolbar-summary"><small class="summarize-summary-history-toolbar-title"></small></summary>
                    <div class="summarize-summary-history-toolbar-content">
                        <div class="summarize-summary-history-toolbar-row">
                            <div class="summarize-summary-history-toolbar-left">
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-sort-time">
                                    <i class="fa-solid fa-arrow-down-wide-short"></i>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-sort-order">
                                    <i class="fa-solid fa-arrow-down-1-9"></i>
                                </button>
                                <div class="summarize-summary-history-list-limit-field">
                                    <label><small data-i18n-text="listLatestLabel">列出最新</small></label>
                                    <input type="number" min="1" step="1" inputmode="numeric" class="text_pole summarize-summary-history-list-limit-input" />
                                    <small><span data-i18n-text="listLatestSuffix">則</span> <span class="summarize-summary-history-hint" data-i18n-text="listLatestHint">(僅影響記憶庫顯示，不影響注入)</span></small>
                                </div>
                            </div>
                            <div class="summarize-summary-history-toolbar-right">
                                <input type="text" class="text_pole summarize-summary-history-search-input" data-i18n-placeholder="searchKeywordPlaceholder" placeholder="查找關鍵字" />
                            </div>
                        </div>
                        <div class="summarize-summary-history-toolbar-row summarize-summary-history-toolbar-row-bottom">
                            <div class="summarize-summary-history-toolbar-left">
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-add-entry summarize-popup-compact-button">
                                    <i class="fa-solid fa-plus"></i>
                                    <span data-i18n-text="newEntryLabel">新增條目</span>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-batch-toggle summarize-popup-compact-button">
                                    <i class="fa-solid fa-list-check"></i>
                                    <span><span data-i18n-text="batchOperationsLabel">批量操作</span><span class="summarize-summary-history-batch-count"></span></span>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-batch-select-all summarize-popup-compact-button" style="display: none;">
                                    <i class="fa-solid fa-check-double"></i>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-collapse-selected summarize-popup-compact-button" style="display: none;">
                                    <i class="fa-solid fa-compress"></i>
                                    <span data-i18n-text="collapseSelectedLabel">收起</span>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-toggle-selected summarize-popup-compact-button" style="display: none;">
                                    <i class="fa-solid fa-power-off"></i>
                                    <span data-i18n-text="toggleSelectedLabel">開/關</span>
                                </button>
                                <select class="text_pole summarize-summary-history-batch-mode-select" style="display: none; width: auto;">
                                    <option value="" selected data-i18n-text="changeStateOption">更改狀態</option>
                                    <option value="constant" data-i18n-text="modeConstantOption">🔵 恆定</option>
                                    <option value="keyword" data-i18n-text="modeKeywordOption">🟢 關鍵字</option>
                                    <option value="vector" data-i18n-text="modeVectorOption">🔗 向量</option>
                                </select>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-copy-selected summarize-popup-compact-button" style="display: none;">
                                    <i class="fa-solid fa-copy"></i>
                                    <span data-i18n-text="copySelectedLabel">複製</span>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-compress-selected summarize-popup-compact-button" style="display: none;">
                                    <i class="fa-solid fa-layer-group"></i>
                                    <span data-i18n-text="compressSelectedLabel">壓縮總結</span>
                                </button>
                                <button type="button" class="menu_button menu_button_icon summarize-summary-history-delete-selected summarize-popup-compact-button" style="display: none;">
                                    <i class="fa-solid fa-trash"></i>
                                    <span data-i18n-text="deleteSelectedLabel">刪除</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </details>
                <div class="summarize-summary-history-list"></div>
            </div>
        `);
        applyDomI18n(template[0]);


        const $toolbarTitle = template.find('.summarize-summary-history-toolbar-title');
        const $sortTimeButton = template.find('.summarize-summary-history-sort-time');
        const $sortOrderButton = template.find('.summarize-summary-history-sort-order');
        const $listLimitInput = template.find('.summarize-summary-history-list-limit-input');
        const $searchInput = template.find('.summarize-summary-history-search-input');
        const $addEntryButton = template.find('.summarize-summary-history-add-entry');
        const $list = template.find('.summarize-summary-history-list');
        const $batchToggleButton = template.find('.summarize-summary-history-batch-toggle');
        const $batchCount = template.find('.summarize-summary-history-batch-count');
        const $batchSelectAllButton = template.find('.summarize-summary-history-batch-select-all');
        const $batchSelectAllIcon = $batchSelectAllButton.find('i');
        const $collapseSelectedButton = template.find('.summarize-summary-history-collapse-selected');
        const $toggleSelectedButton = template.find('.summarize-summary-history-toggle-selected');
        const $batchModeSelect = template.find('.summarize-summary-history-batch-mode-select');
        const $copySelectedButton = template.find('.summarize-summary-history-copy-selected');
        const $compressSelectedButton = template.find('.summarize-summary-history-compress-selected');
        const $deleteSelectedButton = template.find('.summarize-summary-history-delete-selected');
        // 記憶庫注入是否啟用（決定條目模式下拉選單、關鍵字設定、順序／觸發%欄位是否顯示）
        const bankInjectionEnabled = !!this.getMemoryBankConfig().enabled;
        // 批量操作：開啟後每張卡片顯示獨立勾選框，可用全選/收起/開關/改狀態/複製/刪除套用於已勾選項目
        let batchModeActive = false;
        const multiSelectIds = new Set();
        // 收合狀態儲存在條目本身（item.collapsed），即時持久化，重開面板/重載後仍保留
        const isCollapsed = (item) => !!item?.collapsed;
        let draggingItemId = null;
        const $dropIndicator = $('<div class="summarize-summary-history-drop-indicator"></div>');
        // 中鍵按住拖動可捲動列表（與左鍵拖曳排序互不干擾）
        let middlePan = null;

        const loadBankConfigIntoForm = () => {
            const cfg = this.getMemoryBankConfig();
            $listLimitInput.val(Number.isInteger(cfg.listDisplayLimit) ? cfg.listDisplayLimit : '');
        };

        // 輸入數字/關鍵字期間節流，避免每個按鍵都重建整份清單 DOM 造成卡頓
        const applyListLimitInput = () => {
            const cfg = this.getMemoryBankConfig();
            cfg.listDisplayLimit = normalizeMemoryBankListDisplayLimit($listLimitInput.val());
            this.persistMemoryBankConfig();
            renderList();
        };
        let listLimitDebounceTimer = null;
        $listLimitInput.on('input', () => {
            clearTimeout(listLimitDebounceTimer);
            listLimitDebounceTimer = setTimeout(applyListLimitInput, 400);
        });
        $listLimitInput.on('change', () => {
            clearTimeout(listLimitDebounceTimer);
            listLimitDebounceTimer = null;
            applyListLimitInput();
        });

        let searchDebounceTimer = null;
        $searchInput.on('input', () => {
            clearTimeout(searchDebounceTimer);
            searchDebounceTimer = setTimeout(renderList, 250);
        });

        $addEntryButton.on('click', () => {
            const created = this.addMemoryBankEntry('');
            if (!created) {
                return;
            }
            historyItems = this.getSummaryHistory();
            justCreatedIds.add(created.id);
            renderList();
            template.find(`[data-summary-id="${created.id}"]`).closest('.summarize-summary-history-item')
                .find('textarea.summarize-summary-history-text').trigger('focus');
        });

        loadBankConfigIntoForm();

        const persist = () => {
            historyItems = this.saveSummaryHistory(historyItems);
        };

        // 由於 saveSummaryHistory 會回傳全新正規化後的物件（非原物件參照），
        // 逐欄位即時儲存前先以 id 將最新變更寫回目前的 historyItems，避免同一張卡片連續操作時遺失中間變更。
        const reconcileAndPersist = (...items) => {
            for (const target of items) {
                const idx = historyItems.findIndex(entry => entry.id === target.id);
                if (idx !== -1) {
                    historyItems[idx] = target;
                }
            }
            persist();
        };

        // 文字類輸入（內容/關鍵字/名稱/順序/觸發%）節流：輸入期間僅累積待儲存項目，停止輸入一段時間後才真正寫入，
        // 避免每個按鍵都觸發一次聊天 metadata 寫入造成卡頓；失焦（change）或關閉彈窗時立即補寫，避免來不及儲存就遺失。
        let persistDebounceTimer = null;
        const dirtyPersistItems = new Set();
        const schedulePersist = (item, delay = 500) => {
            dirtyPersistItems.add(item);
            clearTimeout(persistDebounceTimer);
            persistDebounceTimer = setTimeout(() => {
                persistDebounceTimer = null;
                const targets = [...dirtyPersistItems];
                dirtyPersistItems.clear();
                reconcileAndPersist(...targets);
            }, delay);
        };
        const flushPersist = (item = null) => {
            if (item) {
                dirtyPersistItems.add(item);
            }
            if (persistDebounceTimer) {
                clearTimeout(persistDebounceTimer);
                persistDebounceTimer = null;
            }
            if (dirtyPersistItems.size === 0) {
                return;
            }
            const targets = [...dirtyPersistItems];
            dirtyPersistItems.clear();
            reconcileAndPersist(...targets);
        };

        // 顯示排序按鈕圖示/提示文字，依全域設定的排序準則與方向切換
        const updateSortButtons = () => {
            const cfg = this.getMemoryBankConfig();
            const timeDesc = cfg.displaySortTimeDirection === MEMORY_BANK_SORT_DIRECTION.DESC;
            const orderDesc = cfg.displaySortOrderDirection === MEMORY_BANK_SORT_DIRECTION.DESC;
            $sortTimeButton.find('i').attr('class', timeDesc ? 'fa-solid fa-arrow-up-wide-short' : 'fa-solid fa-arrow-down-wide-short');
            $sortTimeButton.attr('title', tSummary('sortTimeButtonTitle', { direction: tSummary(timeDesc ? 'sortTimeDesc' : 'sortTimeAsc') }));
            $sortOrderButton.find('i').attr('class', orderDesc ? 'fa-solid fa-arrow-down-9-1' : 'fa-solid fa-arrow-down-1-9');
            $sortOrderButton.attr('title', tSummary('sortOrderButtonTitle', { direction: tSummary(orderDesc ? 'sortOrderDesc' : 'sortOrderAsc') }));
            $sortTimeButton.toggleClass('summarize-summary-history-sort-active', cfg.displaySortField === MEMORY_BANK_SORT_FIELD.TIME);
            $sortOrderButton.toggleClass('summarize-summary-history-sort-active', cfg.displaySortField === MEMORY_BANK_SORT_FIELD.ORDER);
        };

        // 點擊排序鈕：切換為該排序準則並切換方向（同一顆鈕再點一次即切換方向）；
        // 由於自訂（手動拖曳）排序永遠優先，主動點擊排序鈕視為使用者想改用該準則顯示，因此一併清除手動排序覆蓋。
        const applySortButtonClick = (field) => {
            const cfg = this.getMemoryBankConfig();
            const directionKey = field === MEMORY_BANK_SORT_FIELD.ORDER ? 'displaySortOrderDirection' : 'displaySortTimeDirection';
            if (cfg.displaySortField === field) {
                cfg[directionKey] = cfg[directionKey] === MEMORY_BANK_SORT_DIRECTION.ASC ? MEMORY_BANK_SORT_DIRECTION.DESC : MEMORY_BANK_SORT_DIRECTION.ASC;
            } else {
                cfg.displaySortField = field;
            }
            this.persistMemoryBankConfig();

            let manualCleared = false;
            for (const item of historyItems) {
                if (Number.isFinite(item.displayOrder)) {
                    item.displayOrder = null;
                    manualCleared = true;
                }
            }
            if (manualCleared) {
                persist();
            }

            updateSortButtons();
            renderList();
        };

        $sortTimeButton.on('click', () => applySortButtonClick(MEMORY_BANK_SORT_FIELD.TIME));
        $sortOrderButton.on('click', () => applySortButtonClick(MEMORY_BANK_SORT_FIELD.ORDER));
        updateSortButtons();

        // 基礎顯示順序：手動拖曳排序（displayOrder，每聊天持久化）優先於排序鈕設定；
        // 「順序」欄位為提示詞注入順位，僅使用者手動更改，永遠不受此視覺排序影響。
        const getSortedItems = () => {
            // 真正手動拖曳過一定會產生「至少兩種不同數值」（逐一遞增編號）；
            // 若所有 displayOrder 都相同（例如舊資料誤存為同一個值），視為尚未手動排序，改用排序鈕準則。
            const distinctDisplayOrders = new Set(
                historyItems.filter(item => Number.isFinite(item.displayOrder)).map(item => item.displayOrder),
            );
            const manualActive = distinctDisplayOrders.size > 1;
            if (manualActive) {
                return historyItems.slice().sort((a, b) => {
                    const aOrder = Number.isFinite(a.displayOrder) ? a.displayOrder : Number.POSITIVE_INFINITY;
                    const bOrder = Number.isFinite(b.displayOrder) ? b.displayOrder : Number.POSITIVE_INFINITY;
                    if (aOrder !== bOrder) {
                        return aOrder - bOrder;
                    }
                    return (a.createdAt || 0) - (b.createdAt || 0);
                });
            }

            const cfg = this.getMemoryBankConfig();
            const byOrder = cfg.displaySortField === MEMORY_BANK_SORT_FIELD.ORDER;
            const direction = byOrder ? cfg.displaySortOrderDirection : cfg.displaySortTimeDirection;
            const multiplier = direction === MEMORY_BANK_SORT_DIRECTION.DESC ? -1 : 1;

            return historyItems.slice().sort((a, b) => {
                const aPrimary = byOrder ? (a.order ?? 100) : (a.updatedAt || a.createdAt || 0);
                const bPrimary = byOrder ? (b.order ?? 100) : (b.updatedAt || b.createdAt || 0);
                if (aPrimary !== bPrimary) {
                    return multiplier * (aPrimary - bPrimary);
                }
                // 主要排序值相同時以次要欄位排列，避免並列項目在切換方向時看起來毫無變化
                const aSecondary = byOrder ? (a.updatedAt || a.createdAt || 0) : (a.order ?? 100);
                const bSecondary = byOrder ? (b.updatedAt || b.createdAt || 0) : (b.order ?? 100);
                return aSecondary - bSecondary;
            });
        };

        // 新增條目一律釘選在本次彈窗顯示的最下方，不受排序準則/方向影響，方便使用者立即找到剛新增的條目
        const justCreatedIds = new Set();
        const pinJustCreatedToEnd = (items) => {
            if (justCreatedIds.size === 0) {
                return items;
            }
            const pinned = [];
            const rest = [];
            for (const item of items) {
                (justCreatedIds.has(item.id) ? pinned : rest).push(item);
            }
            return rest.concat(pinned);
        };

        const buildSummaryLine = () => {
            const enabledCount = historyItems.filter(item => item.included !== false).length;
            const includePastSummaries = $('#memory_include_past_summaries').prop('checked') ?? true;

            if (!includePastSummaries) {
                return tSummary('summaryLineNoPast', { total: historyItems.length, enabled: enabledCount });
            }

            const includedItems = historyItems.filter(item => item.included !== false);
            const selectedForMacro = this.getSelectedPastSummariesForMacro(includedItems);
            return tSummary('summaryLine', { total: historyItems.length, enabled: enabledCount, included: selectedForMacro.length });
        };

        const updateBatchSelectAllButton = () => {
            const allIds = historyItems.map(item => String(item.id || '').trim());
            const allSelected = allIds.length > 0 && allIds.every(id => multiSelectIds.has(id));
            $batchSelectAllIcon.attr('class', allSelected ? 'fa-regular fa-square' : 'fa-solid fa-check-double');
            $batchSelectAllButton.attr('title', tSummary(allSelected ? 'deselectAllTitle' : 'selectAllTitle'));
        };

        const updateBatchControls = () => {
            $batchToggleButton.toggleClass('summarize-summary-history-batch-toggle-active', batchModeActive);
            $batchCount.text(batchModeActive ? `:${multiSelectIds.size}` : '');
            $batchSelectAllButton.toggle(batchModeActive);
            $collapseSelectedButton.toggle(batchModeActive);
            $toggleSelectedButton.toggle(batchModeActive);
            $batchModeSelect.toggle(batchModeActive);
            $copySelectedButton.toggle(batchModeActive);
            $compressSelectedButton.toggle(batchModeActive);
            $deleteSelectedButton.toggle(batchModeActive);

            const hasSelection = multiSelectIds.size > 0;
            $collapseSelectedButton.prop('disabled', !hasSelection);
            $toggleSelectedButton.prop('disabled', !hasSelection);
            $batchModeSelect.prop('disabled', !hasSelection);
            $copySelectedButton.prop('disabled', !hasSelection);
            $compressSelectedButton.prop('disabled', !hasSelection);
            $deleteSelectedButton.prop('disabled', !hasSelection);
            updateBatchSelectAllButton();
        };

        const updateToolbarState = () => {
            updateBatchControls();
            $toolbarTitle.text(buildSummaryLine());
        };

        const exitBatchMode = () => {
            batchModeActive = false;
            multiSelectIds.clear();
        };

        const removeItemsByIdSet = (ids) => {
            if (!(ids instanceof Set) || ids.size === 0) {
                return 0;
            }

            const beforeCount = historyItems.length;
            historyItems = historyItems.filter(item => !ids.has(String(item.id || '').trim()));

            for (const id of ids) {
                multiSelectIds.delete(id);
            }

            persist();
            return Math.max(0, beforeCount - historyItems.length);
        };

        let renderedItems = [];

        const renderList = () => {
            updateToolbarState();
            $dropIndicator.detach();

            if (historyItems.length === 0) {
                $list.empty().append($('<small class="summarize-popup-empty-note"></small>').text(tSummary('emptyHistoryNote')));
                return;
            }

            const sortedItems = getSortedItems();
            const searchQuery = String($searchInput.val() || '').trim().toLowerCase();
            let baseItems = sortedItems;

            if (searchQuery) {
                baseItems = sortedItems.filter(item => {
                    const haystack = [
                        item.text,
                        item.displayName,
                        Array.isArray(item.keywords) ? item.keywords.join(' ') : '',
                    ].join(' ').toLowerCase();
                    return haystack.includes(searchQuery);
                });
            } else {
                const displayLimit = this.getMemoryBankConfig().listDisplayLimit;
                if (Number.isInteger(displayLimit) && displayLimit > 0 && sortedItems.length > displayLimit) {
                    // 「列出最新 N 則」依建立時間取最新，與 order（顯示/注入順序）無關
                    const latestIds = new Set(
                        historyItems.slice()
                            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
                            .slice(-displayLimit)
                            .map(item => item.id),
                    );
                    baseItems = sortedItems.filter(item => latestIds.has(item.id));
                }
            }

            const visibleItems = pinJustCreatedToEnd(baseItems);
            renderedItems = visibleItems;

            $list.empty();

            if (visibleItems.length === 0) {
                $list.empty().append($('<small class="summarize-popup-empty-note"></small>').text(tSummary('noMatchNote')));
                return;
            }

            for (const item of visibleItems) {
                const $card = $('<div class="summarize-summary-history-item"></div>')
                    .attr('data-summary-id', item.id)
                    .attr('draggable', 'false');

                $card.on('dragstart', (event) => {
                    draggingItemId = item.id;
                    $card.addClass('summarize-summary-history-item-dragging');
                    event.originalEvent?.dataTransfer?.setData('text/plain', item.id);
                    if (event.originalEvent?.dataTransfer) {
                        event.originalEvent.dataTransfer.effectAllowed = 'move';
                    }
                });
                $card.on('dragend', () => {
                    draggingItemId = null;
                    if (dragOverRafId !== null) {
                        cancelAnimationFrame(dragOverRafId);
                        dragOverRafId = null;
                    }
                    $card.attr('draggable', 'false').removeClass('summarize-summary-history-item-dragging');
                    $dropIndicator.detach();
                });
                $card.on('mouseup', () => {
                    if (!draggingItemId) {
                        $card.attr('draggable', 'false');
                    }
                });

                const $header = $('<div class="summarize-summary-history-item-header"></div>');
                const $headerLeft = $('<div class="summarize-summary-history-item-header-left"></div>');
                const $headerRight = $('<div class="summarize-summary-history-item-header-right"></div>');

                if (batchModeActive) {
                    const $multiSelectCheckbox = $('<input type="checkbox" class="summarize-summary-history-multi-select" />')
                        .attr('title', tSummary('multiSelectTitle'))
                        .prop('checked', multiSelectIds.has(String(item.id || '').trim()));
                    $multiSelectCheckbox.on('change', () => {
                        const itemId = String(item.id || '').trim();
                        if ($multiSelectCheckbox.prop('checked')) {
                            multiSelectIds.add(itemId);
                        } else {
                            multiSelectIds.delete(itemId);
                        }
                        updateBatchControls();
                    });
                    $headerLeft.append($multiSelectCheckbox);
                }

                const $dragHandle = $('<button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-drag-handle"><i class="fa-solid fa-grip-lines"></i></button>')
                    .attr('title', tSummary('dragHandleTitle'));
                $dragHandle.on('mousedown', (event) => {
                    if (event.button !== 0) {
                        return;
                    }
                    $card.attr('draggable', 'true');
                });
                $headerLeft.append($dragHandle);

                {
                    const collapsedNow = isCollapsed(item);
                    const $collapseButton = $('<button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-collapse-toggle"></button>')
                        .attr('title', tSummary(collapsedNow ? 'expandContentTitle' : 'collapseContentTitle'))
                        .append($(`<i class="fa-solid ${collapsedNow ? 'fa-circle-chevron-down' : 'fa-circle-chevron-up'}"></i>`));
                    $collapseButton.on('click', () => {
                        item.collapsed = !item.collapsed;
                        reconcileAndPersist(item);
                        renderList();
                    });
                    $headerLeft.append($collapseButton);
                }

                const $includeCheckbox = $('<input type="checkbox" class="summarize-summary-history-include" />')
                    .prop('checked', item.included !== false);
                const $toggleSlider = $('<span class="summarize-summary-history-toggle-slider"></span>');
                const $enableToggleLabel = $('<label class="summarize-summary-history-toggle-switch"></label>')
                    .attr('title', tSummary('enableToggleTitle'))
                    .append($includeCheckbox, $toggleSlider);

                const $nameInput = $('<input type="text" class="text_pole summarize-summary-history-item-name" />')
                    .attr('placeholder', this.getSummaryHistoryFloorLabel(item))
                    .attr('maxlength', 60)
                    .val(item.displayName || '');

                $headerLeft.append($enableToggleLabel, $nameInput);

                const $tokenMeta = $('<small class="summarize-summary-history-token-meta"></small>').text(this.formatTokenCountText(null));
                const metaText = this.formatTimestamp(item.updatedAt || item.createdAt);
                const $meta = $('<small class="summarize-summary-history-updated-meta"></small>').text(metaText ? tSummary('updatedMetaText', { time: metaText }) : '');
                const $copySingleButton = $('<button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-copy-single"><i class="fa-solid fa-copy"></i></button>')
                    .attr('title', tSummary('copySingleTitle'));
                const $deleteSingleButton = $('<button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-delete-single"><i class="fa-solid fa-trash"></i></button>')
                    .attr({ title: tSummary('deleteSingleTitle'), 'aria-label': tSummary('deleteSingleTitle') });

                $headerRight.append($tokenMeta, $meta, $copySingleButton, $deleteSingleButton);
                $header.append($headerLeft, $headerRight);
                $card.append($header);

                // 彈窗尚未掛載到 DOM 時結果可能已先回傳，故不檢查是否已連結，直接寫入元素
                this.getSummaryHistoryTokenCount(item)
                    .then(tokenCount => {
                        $tokenMeta.text(this.formatTokenCountText(tokenCount));
                    })
                    .catch(() => {
                        $tokenMeta.text(this.formatTokenCountText(null));
                    });

                $card.toggleClass('summarize-summary-history-item-disabled', item.included === false);

                $includeCheckbox.on('change', () => {
                    const checked = $includeCheckbox.prop('checked');
                    item.included = checked;
                    item.bankEnabled = checked;
                    $card.toggleClass('summarize-summary-history-item-disabled', !checked);
                    reconcileAndPersist(item);
                    updateToolbarState();
                });

                $nameInput.on('input', () => {
                    item.displayName = String($nameInput.val() || '').trim();
                    schedulePersist(item);
                });
                $nameInput.on('change', () => {
                    item.displayName = String($nameInput.val() || '').trim();
                    flushPersist(item);
                });

                $copySingleButton.on('click', async () => {
                    try {
                        const copied = await copyTextToClipboard(item.text);
                        if (!copied) {
                            throw new Error(tSummary('copyUnsupported'));
                        }
                        this.toastr?.success(tSummary('copiedSingleToast'));
                    } catch (error) {
                        this.toastr?.error(tSummary('copyFailedToast', { message: error?.message || tSummary('unknownError') }));
                    }
                });

                $deleteSingleButton.on('click', () => {
                    const itemId = String(item.id || '').trim();
                    if (!itemId) {
                        return;
                    }

                    const confirmed = window.confirm(
                        tSummary('confirmDeleteSingle', { name: item.displayName || this.getSummaryHistoryFloorLabel(item) }),
                    );
                    if (!confirmed) {
                        return;
                    }

                    const removedCount = removeItemsByIdSet(new Set([itemId]));
                    if (removedCount > 0) {
                        renderList();
                        this.toastr?.success(tSummary('deletedSingleToast'));
                    }
                });

                if (isCollapsed(item)) {
                    $card.addClass('summarize-summary-history-item-collapsed');
                }

                const $modeSelect = $(`
                    <select class="text_pole summarize-summary-history-item-mode">
                        <option value="constant">🔵</option>
                        <option value="keyword">🟢</option>
                        <option value="vector">🔗</option>
                    </select>
                `).val(item.mode).toggle(bankInjectionEnabled);
                $headerLeft.append($modeSelect);

                // 順序／觸發%置於 mode 選單之後的 header 區塊，條目收合時仍維持顯示，不隨內容一併收起
                const $orderInput = $('<input type="number" step="1" class="text_pole summarize-summary-history-item-order" />').attr('title', tSummary('orderInputTitle')).val(item.order ?? 100);
                const $probabilityInput = $('<input type="number" min="0" max="100" step="1" class="text_pole summarize-summary-history-item-probability" />').attr('title', tSummary('probabilityInputTitle')).val(item.triggerChance ?? 100);
                const $orderProbabilityFields = $('<div class="summarize-summary-history-item-order-fields"></div>')
                    .append(
                        $('<label><small></small></label>').find('small').text(tSummary('orderFieldLabel')).end(), $orderInput,
                        $('<label><small></small></label>').find('small').text(tSummary('probabilityFieldLabel')).end(), $probabilityInput,
                    )
                    .toggle(bankInjectionEnabled);
                $headerLeft.append($orderProbabilityFields);

                // 由 ST 全域的 .editor_maximize 處理器依 data-for 開啟大版面編輯器，輸入內容會回寫原 textarea 並觸發 input
                const textareaId = `memory_bank_entry_text_${String(item.id).replace(/[^\w-]/g, '_')}`;
                const $expandEditorButton = $('<button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button editor_maximize"><i class="fa-solid fa-maximize"></i></button>')
                    .attr({ 'data-for': textareaId, title: tSummary('expandEditorTitle'), 'aria-label': tSummary('expandEditorTitle') });
                $headerLeft.append($expandEditorButton);

                const applyOrderInput = () => {
                    const parsed = Number.parseInt($orderInput.val(), 10);
                    item.order = Number.isFinite(parsed) ? parsed : 100;
                };
                $orderInput.on('input', () => { applyOrderInput(); schedulePersist(item); });
                $orderInput.on('change', () => { applyOrderInput(); flushPersist(item); });

                const applyProbabilityInput = () => {
                    const parsed = Number.parseInt($probabilityInput.val(), 10);
                    item.triggerChance = Number.isFinite(parsed) ? Math.min(100, Math.max(0, parsed)) : 100;
                };
                $probabilityInput.on('input', () => { applyProbabilityInput(); schedulePersist(item); });
                $probabilityInput.on('change', () => { applyProbabilityInput(); flushPersist(item); });

                const $textarea = $('<textarea class="text_pole summarize-summary-history-text" rows="5"></textarea>')
                    .attr({ id: textareaId, 'data-summary-id': item.id })
                    .val(item.text || '');

                const $keywordSettings = $(`
                    <details class="summarize-summary-history-item-keyword-settings">
                        <summary><small data-i18n-text="keywordSettingsLabel">關鍵字設定</small></summary>
                        <div class="summarize-summary-history-item-keyword-body">
                            <input type="text" class="text_pole summarize-summary-history-item-keywords" style="width: 100%;" data-i18n-placeholder="keywordsInputPlaceholder" />
                            <div class="summarize-summary-history-keyword-options">
                                <label class="checkbox_label summarize-checkbox-secondary summarize-checkbox-like-specify">
                                    <input type="checkbox" class="summarize-summary-history-item-case-sensitive" />
                                    <span class="summarize-label-size-13" data-i18n-text="caseSensitiveLabel">區分大小寫</span>
                                </label>
                                <label class="checkbox_label summarize-checkbox-secondary summarize-checkbox-like-specify">
                                    <input type="checkbox" class="summarize-summary-history-item-whole-words" />
                                    <span class="summarize-label-size-13" data-i18n-text="wholeWordsLabel">全字匹配</span>
                                </label>
                            </div>
                        </div>
                    </details>
                `);
                applyDomI18n($keywordSettings[0]);
                const $keywordsInput = $keywordSettings.find('.summarize-summary-history-item-keywords').val(formatKeywordsForInput(item.keywords));
                const $caseSensitiveCheckbox = $keywordSettings.find('.summarize-summary-history-item-case-sensitive').prop('checked', !!item.caseSensitive);
                const $wholeWordsCheckbox = $keywordSettings.find('.summarize-summary-history-item-whole-words').prop('checked', !!item.matchWholeWords);
                const $keywordRow = $('<div class="summarize-summary-history-item-keyword-row"></div>').append($keywordSettings);

                // 關鍵字與向量比對並存：兩者皆可設定自訂關鍵字，恆定模式無需關鍵字才隱藏；未啟用記憶庫注入時也一律隱藏
                const updateKeywordVisibility = () => {
                    const mode = $modeSelect.val();
                    $keywordSettings.toggle(bankInjectionEnabled && (mode === INDEPENDENT_MEMORY_MODE.KEYWORD || mode === INDEPENDENT_MEMORY_MODE.VECTOR));
                };
                updateKeywordVisibility();

                const persistBankFieldChange = async (patch) => {
                    const previousMode = item.mode;
                    const previousVectorHash = item.vectorHash;
                    Object.assign(item, patch);
                    reconcileAndPersist(item);

                    if (!this.independentMemoryService) {
                        return;
                    }

                    const context = this.getContext ? this.getContext() : null;

                    if (previousMode === INDEPENDENT_MEMORY_MODE.VECTOR && item.mode !== INDEPENDENT_MEMORY_MODE.VECTOR && previousVectorHash) {
                        await this.independentMemoryService.removeEntryVector({ ...item, vectorHash: previousVectorHash }, context).catch(() => { });
                        item.vectorHash = null;
                        reconcileAndPersist(item);
                    }
                    // 切換為向量模式時不即時嵌入，聊天查詢前才會同步，避免編輯條目就產生嵌入請求。
                };

                $modeSelect.on('change', () => {
                    updateKeywordVisibility();
                    void persistBankFieldChange({ mode: normalizeIndependentMemoryMode($modeSelect.val()) });
                });

                $keywordsInput.on('input', () => {
                    item.keywords = parseKeywordsInput($keywordsInput.val());
                    schedulePersist(item);
                });
                $keywordsInput.on('change', () => {
                    item.keywords = parseKeywordsInput($keywordsInput.val());
                    flushPersist(item);
                });

                $caseSensitiveCheckbox.on('change', () => {
                    item.caseSensitive = $caseSensitiveCheckbox.prop('checked');
                    reconcileAndPersist(item);
                });

                $wholeWordsCheckbox.on('change', () => {
                    item.matchWholeWords = $wholeWordsCheckbox.prop('checked');
                    reconcileAndPersist(item);
                });

                let tokenRefreshVersion = 0;
                const refreshTokenFromTextarea = async () => {
                    const requestVersion = ++tokenRefreshVersion;
                    const tokenCount = await this.countTokensWithCurrentTokenizer(String($textarea.val() || ''));

                    if (requestVersion !== tokenRefreshVersion) {
                        return;
                    }

                    $tokenMeta.text(this.formatTokenCountText(tokenCount));
                };
                const reportTokenRefreshFailure = () => {
                    $tokenMeta.text(this.formatTokenCountText(null));
                };

                // 符元計算會呼叫目前斷詞器（可能是遠端 API），節流避免每個按鍵都觸發一次請求
                let tokenRefreshTimer = null;
                $textarea.on('input', () => {
                    item.text = String($textarea.val() || '');
                    item.updatedAt = Date.now();
                    schedulePersist(item);

                    clearTimeout(tokenRefreshTimer);
                    tokenRefreshTimer = setTimeout(() => {
                        tokenRefreshTimer = null;
                        refreshTokenFromTextarea().catch(reportTokenRefreshFailure);
                    }, 400);
                });
                $textarea.on('change', () => {
                    item.text = String($textarea.val() || '');
                    item.updatedAt = Date.now();
                    flushPersist(item);

                    clearTimeout(tokenRefreshTimer);
                    tokenRefreshTimer = null;
                    refreshTokenFromTextarea().catch(reportTokenRefreshFailure);
                });

                // 收合時仍保留（隱藏的）textarea，放大編輯器需要它存在於 DOM
                $card.append($textarea);
                if (isCollapsed(item)) {
                    $textarea.hide();
                } else {
                    $card.append($keywordRow);
                }

                $list.append($card);
            }
        };

        // 以 requestAnimationFrame 節流 dragover，且指示線已在正確位置時跳過搬移，避免拖曳卡頓
        let dragOverRafId = null;
        let pendingDragOverEvent = null;

        const processDragOver = () => {
            dragOverRafId = null;
            const event = pendingDragOverEvent;
            pendingDragOverEvent = null;
            if (!event || !draggingItemId) {
                return;
            }

            const listEl = $list[0];
            const listRect = listEl.getBoundingClientRect();
            const pointerY = event.clientY;
            const scrollMargin = 36;
            if (pointerY - listRect.top < scrollMargin) {
                listEl.scrollTop -= 14;
            } else if (listRect.bottom - pointerY < scrollMargin) {
                listEl.scrollTop += 14;
            }

            const $target = $(document.elementFromPoint(event.clientX, pointerY)).closest('.summarize-summary-history-item');
            if ($target.length === 0 || $target.attr('data-summary-id') === draggingItemId) {
                return;
            }

            const targetRect = $target[0].getBoundingClientRect();
            const offsetY = pointerY - targetRect.top;
            const wantBefore = offsetY < targetRect.height / 2;
            const alreadyBefore = $dropIndicator[0].nextElementSibling === $target[0];
            const alreadyAfter = $dropIndicator[0].previousElementSibling === $target[0];

            // 指示線已在正確位置時跳過 DOM 搬移，避免每個影格都強制觸發 reflow
            if (wantBefore && alreadyBefore) {
                return;
            }
            if (!wantBefore && alreadyAfter) {
                return;
            }

            if (wantBefore) {
                $dropIndicator.insertBefore($target);
            } else {
                $dropIndicator.insertAfter($target);
            }
        };

        $list.on('dragover', (event) => {
            if (!draggingItemId) {
                return;
            }
            event.preventDefault();
            if (event.originalEvent?.dataTransfer) {
                event.originalEvent.dataTransfer.dropEffect = 'move';
            }

            pendingDragOverEvent = {
                clientX: event.originalEvent?.clientX ?? event.clientX,
                clientY: event.originalEvent?.clientY ?? event.clientY,
            };
            if (dragOverRafId === null) {
                dragOverRafId = requestAnimationFrame(processDragOver);
            }
        });

        $list.on('dragleave', (event) => {
            const relatedTarget = event.originalEvent?.relatedTarget ?? null;
            if (event.target === $list[0] && !$list[0].contains(relatedTarget)) {
                $dropIndicator.detach();
            }
        });

        $list.on('drop', (event) => {
            event.preventDefault();
            const sourceId = draggingItemId;
            draggingItemId = null;

            if (!sourceId) {
                $dropIndicator.detach();
                return;
            }

            const ordered = renderedItems.slice();
            const draggedIndex = ordered.findIndex(entry => entry.id === sourceId);
            if (draggedIndex === -1) {
                $dropIndicator.detach();
                return;
            }

            const [draggedItem] = ordered.splice(draggedIndex, 1);
            let insertIndex = ordered.length;
            const $nextCard = $dropIndicator.next('.summarize-summary-history-item');
            if ($nextCard.length > 0) {
                const nextId = $nextCard.attr('data-summary-id');
                const idx = ordered.findIndex(entry => entry.id === nextId);
                if (idx !== -1) {
                    insertIndex = idx;
                }
            }

            ordered.splice(insertIndex, 0, draggedItem);

            // 拖曳僅改變「視覺順序」（displayOrder，每聊天持久化），永遠不觸碰「順序」欄位（提示詞注入順位，僅使用者手動更改才會變動）。
            // 未在本次拖曳可見範圍內的條目（例如被搜尋篩選掉）維持其原本相對位置，僅將目前顯示的這批條目依新排列插回。
            const visibleIds = new Set(renderedItems.map(entry => entry.id));
            const baseline = getSortedItems();
            const merged = [];
            let cursor = 0;
            for (const entry of baseline) {
                if (visibleIds.has(entry.id)) {
                    merged.push(ordered[cursor]);
                    cursor += 1;
                } else {
                    merged.push(entry);
                }
            }

            merged.forEach((entry, idx) => { entry.displayOrder = idx; });
            reconcileAndPersist(...merged);
            // 使用者已手動拖曳排序，取消「新增條目釘選最下方」的暫時性效果，避免剛拖走的新條目又被拉回底部
            justCreatedIds.clear();
            $dropIndicator.detach();
            renderList();
        });

        $batchSelectAllButton.on('click', () => {
            const allIds = historyItems.map(item => String(item.id || '').trim());
            const allSelected = allIds.length > 0 && allIds.every(id => multiSelectIds.has(id));
            if (allSelected) {
                multiSelectIds.clear();
            } else {
                for (const id of allIds) {
                    multiSelectIds.add(id);
                }
            }
            renderList();
        });

        $batchToggleButton.on('click', () => {
            if (!batchModeActive && historyItems.length === 0) {
                return;
            }

            if (batchModeActive) {
                exitBatchMode();
            } else {
                batchModeActive = true;
                multiSelectIds.clear();
            }
            renderList();
        });

        $collapseSelectedButton.on('click', () => {
            if (multiSelectIds.size === 0) {
                this.toastr?.warning(tSummary('selectItemsFirst'));
                return;
            }

            const targets = historyItems.filter(item => multiSelectIds.has(String(item.id || '').trim()));
            const allCollapsed = targets.every(item => item.collapsed);
            for (const item of targets) {
                item.collapsed = !allCollapsed;
            }

            persist();
            renderList();
        });

        $toggleSelectedButton.on('click', () => {
            if (multiSelectIds.size === 0) {
                this.toastr?.warning(tSummary('selectItemsFirst'));
                return;
            }

            const targets = historyItems.filter(item => multiSelectIds.has(String(item.id || '').trim()));
            const allEnabled = targets.every(item => item.included !== false);
            const nextState = !allEnabled;

            for (const item of targets) {
                item.included = nextState;
                item.bankEnabled = nextState;
            }

            persist();
            renderList();
            this.toastr?.success(tSummary('toggledSelectedToast', { count: targets.length, state: tSummary(nextState ? 'stateOn' : 'stateOff') }));
        });

        const BATCH_MODE_LABEL_KEYS = { constant: 'modeConstantName', keyword: 'modeKeywordName', vector: 'modeVectorName' };
        const getBatchModeLabel = (mode) => tSummary(BATCH_MODE_LABEL_KEYS[mode] || 'modeConstantName');
        $batchModeSelect.on('change', () => {
            const nextMode = $batchModeSelect.val();
            $batchModeSelect.val('');

            if (!nextMode || multiSelectIds.size === 0) {
                return;
            }

            const targets = historyItems.filter(item => multiSelectIds.has(String(item.id || '').trim()));
            const confirmed = window.confirm(
                tSummary('confirmBatchMode', { count: targets.length, mode: getBatchModeLabel(nextMode) }),
            );
            if (!confirmed) {
                return;
            }

            for (const item of targets) {
                item.mode = normalizeIndependentMemoryMode(nextMode);
            }

            persist();
            renderList();
            this.toastr?.success(tSummary('batchModeSetToast', { count: targets.length, mode: getBatchModeLabel(nextMode) }));
        });

        $copySelectedButton.on('click', async () => {
            if (multiSelectIds.size === 0) {
                this.toastr?.warning(tSummary('selectToCopyFirst'));
                return;
            }

            const selectedTexts = historyItems
                .filter(item => multiSelectIds.has(String(item.id || '').trim()))
                .map(item => String(item.text || '').trim())
                .filter(Boolean);

            if (selectedTexts.length === 0) {
                this.toastr?.warning(tSummary('nothingToCopy'));
                return;
            }

            try {
                const copied = await copyTextToClipboard(selectedTexts.join('\n\n'));
                if (!copied) {
                    throw new Error(tSummary('copyUnsupported'));
                }
                this.toastr?.success(tSummary('copiedSelectedToast', { count: selectedTexts.length }));
            } catch (error) {
                this.toastr?.error(tSummary('copyFailedToast', { message: error?.message || tSummary('unknownError') }));
            }

            renderList();
        });

        $compressSelectedButton.on('click', async () => {
            if (multiSelectIds.size === 0) {
                this.toastr?.warning(tSummary('selectItemsFirst'));
                return;
            }

            const targets = historyItems.filter(item => multiSelectIds.has(String(item.id || '').trim()));
            const confirmed = window.confirm(tSummary('confirmCompressSelected', { count: targets.length }));
            if (!confirmed) {
                return;
            }

            $compressSelectedButton.prop('disabled', true);
            flushPersist();
            const created = await this.compressSummaryEntries(targets);
            if (created) {
                historyItems = this.getSummaryHistory();
                justCreatedIds.add(created.id);
            }
            renderList();
        });

        $deleteSelectedButton.on('click', () => {
            if (multiSelectIds.size === 0) {
                this.toastr?.warning(tSummary('selectToDeleteFirst'));
                return;
            }

            const selectedCount = multiSelectIds.size;
            const confirmed = window.confirm(
                tSummary('confirmDeleteSelected', { count: selectedCount }),
            );
            if (!confirmed) {
                return;
            }

            const removedCount = removeItemsByIdSet(new Set(multiSelectIds));
            renderList();
            this.toastr?.success(tSummary('deletedSelectedToast', { count: removedCount }));
        });

        renderList();

        // 中鍵按住拖動可捲動列表，與左鍵拖曳排序互不干擾
        const listEl = $list[0];
        $list.on('mousedown', (event) => {
            if (event.button !== 1) {
                return;
            }
            event.preventDefault();
            middlePan = { startY: event.clientY, startScrollTop: listEl.scrollTop };
        });
        const handleMiddlePanMove = (event) => {
            if (!middlePan) {
                return;
            }
            listEl.scrollTop = middlePan.startScrollTop - (event.clientY - middlePan.startY);
        };
        const handleMiddlePanEnd = (event) => {
            if (middlePan && event.button === 1) {
                middlePan = null;
            }
        };
        $(document).on('mousemove.summaryHistoryPan', handleMiddlePanMove);
        $(document).on('mouseup.summaryHistoryPan', handleMiddlePanEnd);

        const { callGenericPopup, POPUP_TYPE } = await import('../../../../../../popup.js');
        const popupPromise = callGenericPopup(template, POPUP_TYPE.TEXT, '', {
            wide: true,
            large: true,
            allowVerticalScrolling: false,
        });

        // 新條目的 order 預設為目前最大值+1，排在最後方，選開面板即捲動至最底部可直接看到最新條目
        const scrollListToBottom = () => {
            listEl.scrollTop = listEl.scrollHeight;
        };
        scrollListToBottom();
        requestAnimationFrame(scrollListToBottom);

        await popupPromise;
        // 關閉前補寫任何仍在節流等待中的編輯，避免來不及儲存就遺失
        flushPersist();
        $(document).off('.summaryHistoryPan');
    }

    encodeApiProfileSelection(profileName) {
        const trimmed = String(profileName || '').trim();
        return trimmed ? `st_profile::${encodeURIComponent(trimmed)}` : 'st_current';
    }

    decodeApiProfileSelection(selectionValue) {
        const raw = String(selectionValue || '');
        if (!raw.startsWith('st_profile::')) {
            return '';
        }

        try {
            return decodeURIComponent(raw.slice('st_profile::'.length)).trim();
        } catch {
            return '';
        }
    }

    resolveApiSourceSelection(selectionValue = null) {
        const raw = String(selectionValue ?? $('#memory_api_source').val() ?? 'st_current');
        const profileName = this.decodeApiProfileSelection(raw);

        if (profileName) {
            return {
                uiValue: raw,
                apiSource: 'st_api',
                stConnectionProfile: profileName,
            };
        }

        return {
            uiValue: 'st_current',
            apiSource: 'st_api',
            stConnectionProfile: '',
        };
    }

    getSavedApiSourceSelection(memoryConfig = this.settings?.memory) {
        return this.encodeApiProfileSelection(memoryConfig?.stConnectionProfile || '');
    }

    normalizeSpecifiedWorldBookSelection(value = '') {
        return String(value || '').trim();
    }

    getScopedSpecifiedWorldBookSelection() {
        const scopedRawValue = this.getScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
        const scopedValue = typeof scopedRawValue === 'string'
            ? this.normalizeSpecifiedWorldBookSelection(scopedRawValue)
            : '';
        const metadataRawValue = this.getFromChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY);
        const metadataExists = metadataRawValue !== undefined;

        if (metadataExists) {
            const metadataValue = this.normalizeSpecifiedWorldBookSelection(metadataRawValue);
            if (metadataValue) {
                if (scopedValue !== metadataValue) {
                    this.setScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY, metadataValue);
                }
            } else if (typeof scopedRawValue === 'string') {
                this.removeScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
            }

            return metadataValue;
        }

        return scopedValue;
    }

    saveCurrentScopedSpecifiedWorldBookSelection(bookName = '') {
        const normalized = this.normalizeSpecifiedWorldBookSelection(bookName);
        const scopedRawValue = this.getScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
        const scopedValue = typeof scopedRawValue === 'string'
            ? this.normalizeSpecifiedWorldBookSelection(scopedRawValue)
            : '';
        const metadataValue = this.normalizeSpecifiedWorldBookSelection(
            this.getFromChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY),
        );
        let shouldPersistMetadata = false;

        if (normalized) {
            if (scopedValue !== normalized) {
                this.setScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY, normalized);
            }
        } else if (typeof scopedRawValue === 'string') {
            this.removeScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
        }

        if (metadataValue !== normalized || this.getFromChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY) === undefined) {
            this.saveToChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY, normalized);
            shouldPersistMetadata = true;
        }

        if (shouldPersistMetadata) {
            this.queueChatMetadataPersist();
        }
    }

    removeCurrentScopedSpecifiedWorldBookSelection() {
        this.saveCurrentScopedSpecifiedWorldBookSelection('');
    }

    applySpecifiedWorldBookSelection(bookName = '') {
        const value = String(bookName || '').trim();
        const $select = $('#memory_worldbook_select');
        if ($select.length === 0) return;

        $select.empty();
        $select.append('<option value="">-- \u4e0d\u6307\u5b9a\uff08\u81ea\u52d5\u5275\u5efa\uff09 --</option>');

        if (value) {
            $select.append(
                $('<option></option>')
                    .val(value)
                    .text(value)
                    .prop('selected', true),
            );
        } else {
            $select.val('');
        }

        // 同步隱藏的 radio 按鈕和 link_to_chat
        $(`input[name="memory_worldbook_mode"][value="${value ? 'specify' : 'auto'}"]`).prop('checked', true);
        $('#memory_worldbook_link_to_chat').prop('checked', !value);
    }

    normalizeReferenceWorldBookSelection(value) {
        if (!value || typeof value !== 'object') {
            return {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        return {
            enabled: !!value.enabled,
            bookName: String(value.bookName || '').trim(),
            entryIds: Array.isArray(value.entryIds)
                ? value.entryIds.map(item => String(item)).filter(Boolean)
                : [],
        };
    }

    isReferenceWorldBookSelectionEmpty(value) {
        const normalized = this.normalizeReferenceWorldBookSelection(value);
        return !normalized.enabled
            && !normalized.bookName
            && normalized.entryIds.length === 0;
    }

    areReferenceWorldBookSelectionsEqual(left, right) {
        const normalizedLeft = this.normalizeReferenceWorldBookSelection(left);
        const normalizedRight = this.normalizeReferenceWorldBookSelection(right);

        if (normalizedLeft.enabled !== normalizedRight.enabled) {
            return false;
        }

        if (normalizedLeft.bookName !== normalizedRight.bookName) {
            return false;
        }

        if (normalizedLeft.entryIds.length !== normalizedRight.entryIds.length) {
            return false;
        }

        return normalizedLeft.entryIds.every((entryId, index) => entryId === normalizedRight.entryIds[index]);
    }

    getScopedReferenceWorldBookSettingsCache() {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        const cache = this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY];
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};
        }

        return this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY];
    }

    getScopedReferenceWorldBookSelection() {
        const key = this.getCurrentWorldBookScopeCacheKey();
        const cache = this.getScopedReferenceWorldBookSettingsCache();
        const scopedExists = !!(key && Object.prototype.hasOwnProperty.call(cache, key));
        const scopedValue = scopedExists
            ? this.normalizeReferenceWorldBookSelection(cache[key])
            : null;
        const metadataValue = this.getFromChatMetadata(CHAT_META_REFERENCE_WORLD_BOOK_KEY);
        const metadataExists = metadataValue !== undefined;

        if (metadataExists) {
            const normalizedMetadataValue = this.normalizeReferenceWorldBookSelection(metadataValue);

            if (!scopedExists || !this.areReferenceWorldBookSelectionsEqual(scopedValue, normalizedMetadataValue)) {
                if (this.isReferenceWorldBookSelectionEmpty(normalizedMetadataValue)) {
                    this.removeScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY);
                } else {
                    this.setScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY, normalizedMetadataValue);
                }
            }

            return normalizedMetadataValue;
        }

        if (scopedExists) {
            return scopedValue;
        }

        return this.normalizeReferenceWorldBookSelection(this.settings?.selected_content?.worldInfo);
    }

    saveCurrentScopedReferenceWorldBookSelection(value) {
        const normalized = this.normalizeReferenceWorldBookSelection(value);
        const shouldRemove = this.isReferenceWorldBookSelectionEmpty(normalized);
        const scopedCache = this.getScopedReferenceWorldBookSettingsCache();
        const key = this.getCurrentWorldBookScopeCacheKey();
        const scopedExists = !!(key && Object.prototype.hasOwnProperty.call(scopedCache, key));
        const scopedValue = scopedExists
            ? this.normalizeReferenceWorldBookSelection(scopedCache[key])
            : null;
        const metadataValue = this.getFromChatMetadata(CHAT_META_REFERENCE_WORLD_BOOK_KEY);
        let shouldPersistMetadata = false;

        if (shouldRemove) {
            if (scopedExists) {
                this.removeScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY);
            }
        } else if (!scopedExists || !this.areReferenceWorldBookSelectionsEqual(scopedValue, normalized)) {
            this.setScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY, normalized);
        }

        if (!this.areReferenceWorldBookSelectionsEqual(metadataValue, normalized) || metadataValue === undefined) {
            this.saveToChatMetadata(CHAT_META_REFERENCE_WORLD_BOOK_KEY, normalized);
            shouldPersistMetadata = true;
        }

        if (shouldPersistMetadata) {
            this.queueChatMetadataPersist();
        }
    }

    removeCurrentScopedReferenceWorldBookSelection() {
        this.saveCurrentScopedReferenceWorldBookSelection({
            enabled: false,
            bookName: '',
            entryIds: [],
        });
    }

    async applyChatScopedWorldBookSettings() {
        this.applySpecifiedWorldBookSelection(this.getScopedSpecifiedWorldBookSelection());
        this.applyScopedWorldBookSettingsToUI();
        await this.loadReferenceWorldBookSelection();
    }

    getScopedWorldBookSettingsCache() {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        const cache = this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY];
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};
        }

        return this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY];
    }

    normalizeChatId(chatId) {
        return String(chatId || '').trim().replace(/\.jsonl$/i, '');
    }

    buildWorldBookScopeDescriptor(context = null) {
        const runtimeContext = context || (this.getContext ? this.getContext() : getContext());
        const normalizedChatId = this.normalizeChatId(runtimeContext?.chatId || runtimeContext?.getCurrentChatId?.());

        if (runtimeContext?.groupId) {
            return {
                kind: 'group',
                ownerId: String(runtimeContext.groupId),
                chatId: normalizedChatId,
            };
        }

        const characterId = Number(runtimeContext?.characterId);
        const characters = Array.isArray(runtimeContext?.characters) ? runtimeContext.characters : [];
        const avatar = String(characters?.[characterId]?.avatar || '').trim();
        const ownerId = avatar || `chid-${Number.isInteger(characterId) ? characterId : 'unknown'}`;

        return {
            kind: 'char',
            ownerId,
            chatId: normalizedChatId,
        };
    }

    buildWorldBookScopeCacheKey(descriptor) {
        const kind = String(descriptor?.kind || '').trim();
        const ownerId = String(descriptor?.ownerId || '').trim();
        const chatId = this.normalizeChatId(descriptor?.chatId || '');
        if (!kind || !ownerId || !chatId) {
            return '';
        }

        return `${kind}:${encodeURIComponent(ownerId)}:${encodeURIComponent(chatId)}`;
    }

    parseWorldBookScopeCacheKey(key) {
        const parts = String(key || '').split(':');
        if (parts.length !== 3) {
            return null;
        }

        const [kind, encodedOwnerId, encodedChatId] = parts;
        if (!kind || !encodedOwnerId || !encodedChatId) {
            return null;
        }

        try {
            return {
                kind,
                ownerId: decodeURIComponent(encodedOwnerId),
                chatId: this.normalizeChatId(decodeURIComponent(encodedChatId)),
            };
        } catch {
            return null;
        }
    }

    getCurrentWorldBookScopeCacheKey() {
        return this.buildWorldBookScopeCacheKey(this.buildWorldBookScopeDescriptor());
    }

    getCurrentScopedWorldBookSettings() {
        const cache = this.getScopedWorldBookSettingsCache();
        const key = this.getCurrentWorldBookScopeCacheKey();
        const scoped = key ? cache[key] : null;

        return {
            worldBookCreatePrimaryKeyword: scoped?.worldBookCreatePrimaryKeyword ?? !!this.settings?.memory?.worldBookCreatePrimaryKeyword,
            worldBookPrimaryKeyword: String(scoped?.worldBookPrimaryKeyword ?? this.settings?.memory?.worldBookPrimaryKeyword ?? '').trim(),
        };
    }

    applyScopedWorldBookSettingsToUI() {
        const scoped = this.getCurrentScopedWorldBookSettings();
        $('#memory_worldbook_create_primary_keyword').prop('checked', !!scoped.worldBookCreatePrimaryKeyword);
        $('#memory_worldbook_primary_keyword').val(scoped.worldBookPrimaryKeyword || '');
    }

    saveCurrentScopedWorldBookSettings() {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) return;

        const cache = this.getScopedWorldBookSettingsCache();
        const currentValue = cache[key] && typeof cache[key] === 'object' && !Array.isArray(cache[key])
            ? cache[key]
            : {};

        cache[key] = {
            ...currentValue,
            worldBookCreatePrimaryKeyword: $('#memory_worldbook_create_primary_keyword').prop('checked'),
            worldBookPrimaryKeyword: String($('#memory_worldbook_primary_keyword').val() || '').trim(),
        };
    }

    removeCurrentScopedWorldBookSettings() {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) return;

        const cache = this.getScopedWorldBookSettingsCache();
        if (Object.prototype.hasOwnProperty.call(cache, key)) {
            delete cache[key];
        }
    }

    cleanupScopedCacheEntries(cache, maxItems = MAX_SCOPED_CACHE_ITEMS) {
        if (!cache || typeof cache !== 'object') {
            return false;
        }

        let changed = false;
        const validKeys = [];

        for (const key of Object.keys(cache)) {
            const parsed = this.parseWorldBookScopeCacheKey(key);
            if (!parsed || !parsed.chatId) {
                delete cache[key];
                changed = true;
                continue;
            }

            validKeys.push(key);
        }

        if (validKeys.length <= maxItems) {
            return changed;
        }

        const currentKey = this.getCurrentWorldBookScopeCacheKey();
        const removableKeys = validKeys
            .filter(key => key !== currentKey)
            .sort((left, right) => left.localeCompare(right));

        let overflow = validKeys.length - maxItems;
        for (const key of removableKeys) {
            if (overflow <= 0) break;
            delete cache[key];
            changed = true;
            overflow -= 1;
        }

        if (overflow > 0 && currentKey && Object.prototype.hasOwnProperty.call(cache, currentKey)) {
            delete cache[currentKey];
            changed = true;
        }

        return changed;
    }

    removeScopedCacheEntriesByChatId(cache, chatId) {
        const normalizedChatId = this.normalizeChatId(chatId);
        if (!normalizedChatId || !cache || typeof cache !== 'object') {
            return false;
        }

        let changed = false;

        for (const key of Object.keys(cache)) {
            const parsed = this.parseWorldBookScopeCacheKey(key);
            if (!parsed || !parsed.chatId) {
                delete cache[key];
                changed = true;
                continue;
            }

            if (parsed.chatId === normalizedChatId) {
                delete cache[key];
                changed = true;
            }
        }

        return changed;
    }

    handleChatDeleted(chatId) {
        const deletedChatId = this.normalizeChatId(chatId);
        if (!deletedChatId) {
            return;
        }

        let changed = false;

        changed = this.removeScopedCacheEntriesByChatId(this.getScopedWorldBookSettingsCache(), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedReferenceWorldBookSettingsCache(), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_SUMMARY_HISTORY_CACHE_KEY), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_SUMMARY_ORDER_MIGRATED_CACHE_KEY), deletedChatId) || changed;

        const context = this.getContext ? this.getContext() : getContext();
        const currentChatId = this.normalizeChatId(context?.chatId || context?.getCurrentChatId?.());

        if (currentChatId && currentChatId === deletedChatId) {
            this.removeFromChatMetadataMany([
                CHAT_META_SPECIFIED_WORLD_BOOK_KEY,
                CHAT_META_REFERENCE_WORLD_BOOK_KEY,
                CHAT_META_SUMMARY_HISTORY_KEY,
                CHAT_META_LAST_SUMMARIZED_FLOOR_KEY,
                CHAT_META_SUMMARY_ORDER_MIGRATED_KEY,
            ]);

            if (this.settings?.selected_content) {
                this.settings.selected_content.worldInfo = {
                    enabled: false,
                    bookName: '',
                    entryIds: [],
                };
            }

            this.updateSummaryHistoryCounter(0);
            this.updateAutoSummarizeStatus();
            changed = true;
        }

        if (changed && this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    cleanupStaleScopedWorldBookSettingsCache() {
        let changed = false;
        changed = this.cleanupScopedCacheEntries(this.getScopedWorldBookSettingsCache()) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedReferenceWorldBookSettingsCache()) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY)) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_SUMMARY_HISTORY_CACHE_KEY)) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY)) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_SUMMARY_ORDER_MIGRATED_CACHE_KEY)) || changed;

        if (changed && this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    // ===== 事件綁定 =====

    bindEventListeners() {
        // 總結按鈕
        $('#memory_summarize_btn').off('click').on('click', () => this.handleSummarizeClick());

        // API 來源切換
        $('#memory_api_source').off('change').on('change', (e) => {
            this.handleApiSourceChange(e.target.value);
        });

        // ST API 連線檔列表刷新
        $('#memory_st_connection_refresh_profiles').off('click').on('click', () => {
            this.refreshSTConnectionProfiles(true);
        });

        $('#memory_output_copy').off('click').on('click', () => this.copyOutputToClipboard());
        $('#memory_view_summary_history').off('click').on('click', () => this.showSummaryHistoryPopup());
        $('#memory_bank_button_settings').off('click').on('click', () => this.showSummaryHistoryPopup());

        $('#memory_indep_auto_add').off('change').on('change', (e) => {
            const cfg = this.getMemoryBankConfig();
            cfg.enabled = !!e.target.checked;
            this.persistMemoryBankConfig();
            $('#memory_bank_entry_rule_settings').toggle(cfg.enabled);
            $('#memory_bank_prefix_details').toggle(cfg.enabled);
        });

        $('#memory_bank_position').off('change').on('change', () => {
            const raw = String($('#memory_bank_position').val() || INDEPENDENT_MEMORY_POSITION.AFTER_MAIN);
            const [position, role] = raw.split(':');
            const cfg = this.getMemoryBankConfig();
            cfg.position = normalizeIndependentMemoryPosition(position);
            if (cfg.position === INDEPENDENT_MEMORY_POSITION.DEPTH) {
                cfg.role = normalizeIndependentMemoryRole(role);
            }
            this.updateMemoryBankDepthVisibility();
            this.persistMemoryBankConfig();
        });

        $('#memory_bank_depth').off('change input').on('change input', () => {
            this.getMemoryBankConfig().depth = normalizeIndependentMemoryDepth($('#memory_bank_depth').val());
            this.persistMemoryBankConfig();
        });

        $('#memory_bank_prefix').off('change input').on('change input', () => {
            this.getMemoryBankConfig().prefix = normalizeIndependentMemoryPrefix($('#memory_bank_prefix').val());
            this.persistMemoryBankConfig();
        });

        $('#memory_compress_prompt').off('change input').on('change input', () => {
            this.getMemoryBankConfig().compressPrompt = normalizeCompressPrompt($('#memory_compress_prompt').val());
            this.persistMemoryBankConfig();
        });

        $('#reset_memory_compress_prompt').off('click').on('click', () => {
            $('#memory_compress_prompt').val(DEFAULT_COMPRESS_PROMPT);
            this.getMemoryBankConfig().compressPrompt = DEFAULT_COMPRESS_PROMPT;
            this.persistMemoryBankConfig();
        });

        $('#memory_bank_create_primary_keyword, #memory_bank_primary_keyword, #memory_bank_entry_state')
            .off('change input').on('change input', () => {
                const cfg = this.getMemoryBankConfig();
                cfg.createPrimaryKeyword = $('#memory_bank_create_primary_keyword').prop('checked');
                cfg.primaryKeyword = String($('#memory_bank_primary_keyword').val() || '').trim();
                cfg.entryState = normalizeIndependentMemoryMode($('#memory_bank_entry_state').val(), INDEPENDENT_MEMORY_MODE.CONSTANT);
                this.persistMemoryBankConfig();
            });

        this.loadMemoryBankConfigIntoForm();

        // 保存設定
        $('#memory_summary_format, #memory_summary_word_count, #memory_summary_language, #memory_include_past_summaries, #memory_past_summaries_limit, #memory_hide_floors_after_summary, #memory_pause_chat_before_summary_complete, #memory_worldbook_entry_state, #memory_worldbook_insertion_depth, #memory_worldbook_exclude_recursion, #memory_worldbook_prevent_recursion')
            .off('change input').on('change input', () => this.saveApiConfig());

        // 「總結 API 納入」欄位僅在勾選「參考過往總結」時顯示
        $('#memory_include_past_summaries').on('change', () => {
            $('#memory_past_summaries_limit_wrapper').toggle($('#memory_include_past_summaries').prop('checked'));
        });

        $('#memory_worldbook_insertion_position').off('change').on('change', () => {
            this.updateWorldBookInsertionDepthVisibility();
            this.saveApiConfig();
        });

        $('#memory_worldbook_link_to_chat, #memory_worldbook_create_primary_keyword, #memory_worldbook_primary_keyword')
            .off('change input').on('change input', () => {
                this.saveCurrentScopedWorldBookSettings();
                this.saveApiConfig();
            });

        // 重置總結格式
        $('#reset_memory_summary_format').off('click').on('click', () => this.resetSummaryFormat());

        // 設定維護
        $('#memory_reset_defaults').off('click').on('click', () => this.resetAllSettingsWithConfirm());
        $('#memory_clear_chat_cache').off('click').on('click', () => this.clearCurrentChatCacheWithConfirm());

        // 世界書模式切換（隱藏的 radio，保持相容性）
        $('input[name="memory_worldbook_mode"]').off('change').on('change', () => {
            this.saveApiConfig();
        });

        // 世界書選擇 & 刷新（選擇改變時同步更新隱藏的 radio 和 link_to_chat）
        $('#memory_worldbook_select').off('change').on('change', () => {
            const hasSpecified = !!String($('#memory_worldbook_select').val() || '').trim();
            // 同步隱藏的 radio 按鈕
            $(`input[name="memory_worldbook_mode"][value="${hasSpecified ? 'specify' : 'auto'}"]`).prop('checked', true);
            // 同步隱藏的 link_to_chat（自動創建時連結，指定時不連結）
            $('#memory_worldbook_link_to_chat').prop('checked', !hasSpecified);
            this.saveApiConfig();
        });
        $('#memory_worldbook_refresh_list').off('click').on('click', () => this.refreshWorldBookList());

        // 參考世界書
        $('#memory_reference_worldbook_enabled').off('change').on('change', (e) => {
            $('#memory_reference_worldbook_settings').toggle(e.target.checked);
            this.saveReferenceWorldBookSelection();
        });

        $('#memory_reference_worldbook_select').off('change').on('change', async (e) => {
            await this.loadReferenceWorldBookEntries(e.target.value);
            this.saveReferenceWorldBookSelection();
        });

        $('#memory_reference_worldbook_refresh').off('click').on('click', () => this.refreshReferenceWorldBookList());

        $('#memory_reference_worldbook_entries').off('change', 'input[type="checkbox"]').on('change', 'input[type="checkbox"]', () => {
            this.saveReferenceWorldBookSelection();
        });

        // 總結後納入世界書 - 控制子選項顯示
        $('#memory_auto_create_world_book').off('change').on('change', (e) => {
            const enabled = e.target.checked;
            $('#memory_worldbook_mode_settings').toggle(enabled);
            this.saveApiConfig();
        });

        // 自動總結設定
        $('#memory_auto_summarize_enabled').off('change').on('change', (e) => {
            const enabled = e.target.checked;
            $('#memory_auto_summarize_settings').toggle(enabled);
            $('#memory_auto_summarize_status').toggle(enabled);
            if (enabled) {
                const lastSummarized = this.getLastSummarizedFloor();
                if (!Number.isInteger(lastSummarized)) {
                    const context = this.getContext ? this.getContext() : getContext();
                    const currentFloor = context?.chat?.length - 1 || 0;
                    this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, currentFloor);
                }
                this.updateAutoSummarizeStatus();
            }
            this.saveApiConfig();
        });

        $('#memory_auto_summarize_interval, #memory_auto_summarize_count, #memory_auto_summarize_retain_floors')
            .off('change input').on('change input', (e) => {
                if (e.target.id === 'memory_auto_summarize_count') {
                    const value = Number.parseInt(e.target.value, 10) || 0;
                    if (value < 1) e.target.value = 1;
                }
                if (e.target.id === 'memory_auto_summarize_retain_floors') {
                    const value = Number.parseInt(e.target.value, 10);
                    if (isNaN(value) || value < 0) e.target.value = 0;
                }
                this.updateAutoSummarizeStatus();
                this.saveApiConfig();
            });

        $('#memory_edit_next_auto_summarize_floor').off('click').on('click', () => this.editNextAutoSummarizeFloor());
        $('#memory_reset_auto_summarize').off('click').on('click', () => this.resetAutoSummarize());
    }

    subscribeToEvents() {
        if (!this.eventBus) return;

        this.eventBus.on('memory:message-start', () => this.showLoading());
        this.eventBus.on('memory:message-complete', async (data) => {
            const response = data.response || '';

            if (!response || response.trim().length < 2) {
                setTimeout(() => {
                    this.toastr?.error(tSummary('emptyAiResponseToast'), tSummary('summaryFailedTitle'));
                }, 100);
                this.displayResponse('');
                this.hideLoading();
                return;
            }

            this.displayResponse(response);
            this.hideLoading();
        });

        this.eventBus.on('memory:message-error', (data) => {
            this.displayError(data.error);
            this.hideLoading();
        });
    }

    async refreshSTConnectionProfiles(showToast = true, preferredSelectionValue = null) {
        const $select = $('#memory_api_source');
        if ($select.length === 0) return;

        try {
            const selectedBefore = preferredSelectionValue ?? $select.val() ?? this.getSavedApiSourceSelection();
            const profiles = await this.memoryService.getSTConnectionProfiles();

            $select.empty();
            $select.append($('<option value="st_current"></option>').text(tSummary('apiSourceCurrentOption')));

            if (profiles.length > 0) {
                const $group = $('<optgroup></optgroup>').attr('label', tSummary('savedApiProfilesGroup'));

                for (const profile of profiles) {
                    const name = String(profile?.name || '').trim();
                    if (!name) continue;
                    const $option = $('<option></option>')
                        .val(this.encodeApiProfileSelection(name))
                        .text(name)
                        .attr('title', name);
                    $group.append($option);
                }

                $select.append($group);
            }

            const resolvedBefore = this.resolveApiSourceSelection(selectedBefore);
            const hasSelection = $select.find(`option[value="${resolvedBefore.uiValue}"]`).length > 0;
            const nextSelection = hasSelection ? resolvedBefore.uiValue : 'st_current';

            $select.val(nextSelection);
            this.handleApiSourceChange(nextSelection, { skipSave: true });

            $('#memory_api_source_hint').text(tSummary('loadedApiProfilesCountText', { count: profiles.length }));

            if (showToast) {
                this.toastr?.success(tSummary('loadedApiProfilesCountText', { count: profiles.length }));
            }
        } catch (error) {
            this.toastr?.error(tSummary('readProfilesFailed', { message: error.message }));
        }
    }

    formatRuntimeNumber(value) {
        const number = Number(value);
        if (!Number.isFinite(number)) {
            return '-';
        }

        if (Number.isInteger(number)) {
            return String(number);
        }

        return String(Number(number.toFixed(4)));
    }

    async updateApiRuntimeHint() {
        const $hint = $('#memory_api_runtime_hint');
        if ($hint.length === 0) {
            return;
        }

        const fallbackLines = [
            tSummary('runtimeHintModel', { value: '-' }),
            tSummary('runtimeHintContextLength', { value: '-' }),
            tSummary('runtimeHintMaxResponse', { value: '-' }),
            tSummary('runtimeHintSamplers', { value: '-' }),
        ];

        try {
            if (!this.memoryService || typeof this.memoryService.getResolvedApiRuntimeConfig !== 'function') {
                throw new Error(tSummary('runtimeResolverUnavailable'));
            }

            const resolvedSelection = this.resolveApiSourceSelection();
            const apiConfig = this.getApiConfig(resolvedSelection);
            const runtime = await this.memoryService.getResolvedApiRuntimeConfig(apiConfig);
            const generation = runtime?.generation || {};

            const source = String(runtime?.source || '').trim() || '-';
            const model = String(runtime?.model || '').trim() || '-';
            const presetName = String(runtime?.presetName || '').trim();
            const contextLength = this.formatRuntimeNumber(generation.contextLength);
            const maxResponseLength = this.formatRuntimeNumber(generation.maxResponseLength);
            const temperature = this.formatRuntimeNumber(generation.temperature);
            const topK = this.formatRuntimeNumber(generation.topK);
            const topP = this.formatRuntimeNumber(generation.topP);
            const topA = this.formatRuntimeNumber(generation.topA);
            const minP = this.formatRuntimeNumber(generation.minP);
            const presencePenalty = this.formatRuntimeNumber(generation.presencePenalty);
            const frequencyPenalty = this.formatRuntimeNumber(generation.frequencyPenalty);
            const repetitionPenalty = this.formatRuntimeNumber(generation.repetitionPenalty);

            const runtimeLines = [
                tSummary('runtimeHintModel', { value: `${model} / ${source}${presetName ? ` (Preset: ${presetName})` : ''}` }),
                tSummary('runtimeHintContextLength', { value: contextLength }),
                tSummary('runtimeHintMaxResponse', { value: maxResponseLength }),
                tSummary('runtimeHintSamplers', { value: `T ${temperature}, K ${topK}, P ${topP}, A ${topA}, MinP ${minP}, Presence ${presencePenalty}, Frequency ${frequencyPenalty}, Rep ${repetitionPenalty}` }),
            ];

            $hint.empty();
            for (const line of runtimeLines) {
                $hint.append($('<small style="display: block; color: var(--SmartThemeEmColor);"></small>').text(line));
            }
        } catch {
            $hint.empty();
            for (const line of fallbackLines) {
                $hint.append($('<small style="display: block; color: var(--SmartThemeEmColor);"></small>').text(line));
            }
        }
    }

    // ===== 總結處理 =====

    async handleSummarizeClick() {
        if (this.isProcessing) return;

        try {
            const settings = extension_settings.summarize_enhanced;
            const context = getContext();

            if (!settings.master_enabled) {
                this.toastr?.warning(tSummary('masterDisabledWarn'));
                return;
            }

            if (!settings.selected_content.chat.enabled) {
                this.toastr?.warning(tSummary('enableChatFirst'));
                return;
            }

            if (!context.chat || context.chat.length === 0) {
                this.toastr?.warning(tSummary('noChatHistory'));
                return;
            }

            const { messages, chatText: chatTexts, floorRange } = await this.collectSummaryChatMessages();

            if (messages.length === 0) {
                this.toastr?.warning(tSummary('noMatchingChat'));
                return;
            }
            const startIndex = floorRange.start;
            const endIndex = floorRange.end;

            const macroContext = await this.buildPromptMacroContext({
                messages,
                floorRange,
                chatText: chatTexts,
            });

            const resolvedApiSelection = this.resolveApiSourceSelection();
            const apiSource = resolvedApiSelection.apiSource;
            const apiConfig = this.getApiConfig(resolvedApiSelection);
            const summaryFormat = this.renderSummaryTemplate(macroContext);

            this.showLoading();
            this.toastr?.info(tSummary('summaryStart', { start: startIndex, end: endIndex }));
            this.isProcessing = true;

            try {
                const result = await this.sendSummaryRequest(summaryFormat, {
                    apiSource,
                    apiConfig,
                });

                if (result.success) {
                    const responseText = String(result.response || '').trim();
                    if (!responseText) {
                        this.toastr?.warning(tSummary('summaryEmptyWarn'));
                        return;
                    }

                    const createdSummaryItem = this.addSummaryHistoryItem(responseText, floorRange);
                    this.updateSummaryHistoryCounter();

                    const isValidResponse = this.isValidSummaryResponse(responseText);
                    if (!isValidResponse) {
                        this.toastr?.warning(tSummary('summaryTooShortWarn'));
                        return;
                    }

                    const autoCreate = $('#memory_auto_create_world_book').prop('checked')
                        || this.settings?.memory?.autoCreateWorldBook
                        || false;
                    if (autoCreate) {
                        await this.createWorldBook(responseText, floorRange);
                    }

                    this.applyMemoryBankAutoAdd(createdSummaryItem);

                    this.toastr?.success(tSummary('summaryDone', { start: startIndex, end: endIndex }));
                    await this.hideFloorsIfEnabled(startIndex, endIndex);
                }
            } catch (error) {
                console.error('[MemoryUI] 總結失敗:', error);
                this.toastr?.error(tSummary('summaryFailed', { message: error.message }));
                this.hideLoading();
            } finally {
                this.isProcessing = false;
            }
        } catch (error) {
            console.error('[MemoryUI] 獲取聊天內容失敗:', error);
            this.toastr?.error(tSummary('getChatFailed', { message: error.message }));
        }
    }

    // ===== API 配置 =====

    handleApiSourceChange(source, options = {}) {
        const { skipSave = false } = options;
        const resolvedSource = this.resolveApiSourceSelection(source);

        $('#memory_api_source').val(resolvedSource.uiValue);
        this.updateApiRuntimeHint();

        if (!skipSave) {
            this.saveApiConfig();
        }
    }

    getApiConfig(resolvedSelection = null) {
        const resolved = resolvedSelection || this.resolveApiSourceSelection();

        return {
            stConnectionProfile: resolved.stConnectionProfile || '',
        };
    }

    async saveApiConfig() {
        if (!this.settings) return;

        const resolvedSource = this.resolveApiSourceSelection();
        const specifiedWorldBook = $('#memory_worldbook_select').val() || '';
        const worldBookInsertionSelection = this.resolveWorldBookInsertionSelection();
        this.saveCurrentScopedWorldBookSettings();
        const persistedLastSummarized = this.getLastSummarizedFloor();

        const memoryConfig = {
            source: 'st_api',
            stConnectionProfile: resolvedSource.stConnectionProfile || '',
            summaryFormat: sanitizeSummaryFormat($('#memory_summary_format').val(), defaultMemorySettings.summaryFormat),
            summaryWordCount: normalizeSummaryWordCount($('#memory_summary_word_count').val(), defaultMemorySettings.summaryWordCount),
            summaryLanguage: normalizeSummaryLanguage(
                $('#memory_summary_language').val(),
                defaultMemorySettings.summaryLanguage,
            ),
            includePastSummaries: $('#memory_include_past_summaries').prop('checked'),
            pastSummariesLimit: normalizePastSummariesLimit($('#memory_past_summaries_limit').val(), defaultMemorySettings.pastSummariesLimit),
            autoCreateWorldBook: $('#memory_auto_create_world_book').prop('checked'),
            // 根據是否有選擇指定世界書來決定模式
            worldBookMode: specifiedWorldBook ? 'specify' : 'auto',
            specifiedWorldBook: '',
            // 自動創建模式下預設連結至聊天；指定世界書時絕對不連結
            worldBookLinkToChat: !specifiedWorldBook,
            worldBookAutoLinkToChat: true,
            worldBookCreatePrimaryKeyword: !!this.settings?.memory?.worldBookCreatePrimaryKeyword,
            worldBookPrimaryKeyword: String(this.settings?.memory?.worldBookPrimaryKeyword || '').trim(),
            worldBookEntryState: $('#memory_worldbook_entry_state').val() || 'always',
            worldBookInsertionPosition: worldBookInsertionSelection.position,
            worldBookInsertionRole: worldBookInsertionSelection.role,
            worldBookInsertionDepth: normalizeWorldBookInsertionDepth(
                $('#memory_worldbook_insertion_depth').val(),
                defaultMemorySettings.worldBookInsertionDepth,
            ),
            worldBookExcludeRecursion: $('#memory_worldbook_exclude_recursion').prop('checked'),
            worldBookPreventRecursion: $('#memory_worldbook_prevent_recursion').prop('checked'),
            scopedWorldBookSettingsByChat: this.getScopedWorldBookSettingsCache(),
            scopedReferenceWorldBookSettingsByChat: this.getScopedReferenceWorldBookSettingsCache(),
            scopedSpecifiedWorldBookByChat: this.getScopedChatStateCache(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY),
            scopedSummaryHistoryByChat: this.getScopedChatStateCache(SCOPED_SUMMARY_HISTORY_CACHE_KEY),
            scopedLastSummarizedFloorByChat: this.getScopedChatStateCache(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY),
            scopedSummaryHistoryOrderMigratedByChat: this.getScopedChatStateCache(SCOPED_SUMMARY_ORDER_MIGRATED_CACHE_KEY),
            autoSummarize: {
                enabled: $('#memory_auto_summarize_enabled').prop('checked'),
                interval: Number.parseInt($('#memory_auto_summarize_interval').val(), 10) || 10,
                messageCount: Math.max(1, Number.parseInt($('#memory_auto_summarize_count').val(), 10) || 10),
                retainFloors: Math.max(0, Number.parseInt($('#memory_auto_summarize_retain_floors').val(), 10) || 0),
                lastSummarizedFloor: Number.isInteger(persistedLastSummarized)
                    ? persistedLastSummarized
                    : (this.settings?.memory?.autoSummarize?.lastSummarizedFloor || 0),
            },
            hideFloorsAfterSummary: $('#memory_hide_floors_after_summary').prop('checked'),
            pauseChatBeforeSummaryComplete: $('#memory_pause_chat_before_summary_complete').prop('checked'),
            // 記憶庫（獨立於本次表單欄位）維持原樣，避免被本函式的整體覆寫沖掉
            independentMemory: this.settings?.memory?.independentMemory || createDefaultIndependentMemorySettings(),
        };

        this.settings.memory = memoryConfig;
        this.saveCurrentScopedSpecifiedWorldBookSelection(specifiedWorldBook);

        const context = this.getContext ? this.getContext() : getContext();
        if (context?.extensionSettings?.summarize_enhanced) {
            context.extensionSettings.summarize_enhanced.memory = JSON.parse(JSON.stringify(this.settings.memory));
        }

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    async loadApiConfig() {
        if (!this.settings) return;

        if (!this.settings.memory) {
            this.settings.memory = createDefaultMemorySettings();
            if (this.saveSettingsDebounced) this.saveSettingsDebounced();
        }

        const config = this.settings.memory;

        // 遷移舊設定
        const source = config.source || 'st_api';
        const legacyProfile = String(source).startsWith('preset::')
            ? String(source).slice('preset::'.length)
            : '';
        const preferredSelection = this.encodeApiProfileSelection(config.stConnectionProfile || legacyProfile || '');
        await this.refreshSTConnectionProfiles(false, preferredSelection);

        $('#memory_summary_format').val(sanitizeSummaryFormat(config.summaryFormat, defaultMemorySettings.summaryFormat));
        $('#memory_summary_word_count').val(normalizeSummaryWordCount(config.summaryWordCount, defaultMemorySettings.summaryWordCount));
        this.renderSummaryLanguageOptions(config.summaryLanguage);
        $('#memory_summary_language').val(normalizeSummaryLanguage(config.summaryLanguage, defaultMemorySettings.summaryLanguage));
        $('#memory_include_past_summaries').prop('checked', config.includePastSummaries !== false);
        $('#memory_past_summaries_limit').val(normalizePastSummariesLimit(config.pastSummariesLimit, defaultMemorySettings.pastSummariesLimit));
        $('#memory_past_summaries_limit_wrapper').toggle(config.includePastSummaries !== false);
        $('#memory_auto_create_world_book').prop('checked', config.autoCreateWorldBook || false);

        // 世界書模式設定（新邏輯：根據是否有指定世界書來決定模式）
        const scopedSpecifiedBook = this.getScopedSpecifiedWorldBookSelection();
        const hasSpecifiedBook = !!scopedSpecifiedBook;
        // 同步隱藏的 radio 按鈕狀態
        $(`input[name="memory_worldbook_mode"][value="${hasSpecifiedBook ? 'specify' : 'auto'}"]`).prop('checked', true);
        $('#memory_worldbook_mode_settings').toggle(config.autoCreateWorldBook || false);
        this.applySpecifiedWorldBookSelection(scopedSpecifiedBook);
        // 同步隱藏的 link_to_chat checkbox（自動創建時預設連結，指定時不連結）
        $('#memory_worldbook_link_to_chat').prop('checked', !hasSpecifiedBook);
        $('#memory_worldbook_create_primary_keyword').prop('checked', !!config.worldBookCreatePrimaryKeyword);
        $('#memory_worldbook_primary_keyword').val(String(config.worldBookPrimaryKeyword || '').trim());
        $('#memory_worldbook_entry_state').val(config.worldBookEntryState || 'always');
        $('#memory_worldbook_exclude_recursion').prop('checked', !!config.worldBookExcludeRecursion);
        $('#memory_worldbook_prevent_recursion').prop('checked', !!config.worldBookPreventRecursion);
        $('#memory_worldbook_insertion_depth').val(normalizeWorldBookInsertionDepth(
            config.worldBookInsertionDepth,
            defaultMemorySettings.worldBookInsertionDepth,
        ));
        const insertionSelectionValue = this.buildWorldBookInsertionSelection(
            config.worldBookInsertionPosition,
            config.worldBookInsertionRole,
        );
        $('#memory_worldbook_insertion_position').val(insertionSelectionValue);
        if ($('#memory_worldbook_insertion_position').val() !== insertionSelectionValue) {
            $('#memory_worldbook_insertion_position').val(this.buildWorldBookInsertionSelection(
                defaultMemorySettings.worldBookInsertionPosition,
                defaultMemorySettings.worldBookInsertionRole,
            ));
        }
        this.updateWorldBookInsertionDepthVisibility();

        // 自動總結設定
        if (config.autoSummarize) {
            $('#memory_auto_summarize_enabled').prop('checked', config.autoSummarize.enabled || false);
            $('#memory_auto_summarize_interval').val(config.autoSummarize.interval || 10);
            $('#memory_auto_summarize_count').val(config.autoSummarize.messageCount || 10);
            $('#memory_auto_summarize_retain_floors').val(Math.max(0, Number.parseInt(config.autoSummarize.retainFloors, 10) || 0));
            $('#memory_auto_summarize_settings').toggle(config.autoSummarize.enabled || false);
            $('#memory_auto_summarize_status').toggle(config.autoSummarize.enabled || false);
            if (config.autoSummarize.enabled) this.updateAutoSummarizeStatus();
        }

        $('#memory_hide_floors_after_summary').prop('checked', config.hideFloorsAfterSummary || false);
        $('#memory_pause_chat_before_summary_complete').prop('checked', !!config.pauseChatBeforeSummaryComplete);

        this.handleApiSourceChange($('#memory_api_source').val() || preferredSelection, { skipSave: true });
        this.applyScopedWorldBookSettingsToUI();
        this.updateApiRuntimeHint();
    }

    getReferenceWorldBookSettings() {
        if (!this.settings.selected_content) {
            this.settings.selected_content = {};
        }

        if (!this.settings.selected_content.worldInfo) {
            this.settings.selected_content.worldInfo = {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        return this.settings.selected_content.worldInfo;
    }

    async loadReferenceWorldBookSelection() {
        const config = this.getScopedReferenceWorldBookSelection();
        this.settings.selected_content.worldInfo = JSON.parse(JSON.stringify(config));
        $('#memory_reference_worldbook_enabled').prop('checked', !!config.enabled);
        $('#memory_reference_worldbook_settings').toggle(!!config.enabled);

        await this.refreshReferenceWorldBookList(false);

        if (config.bookName) {
            $('#memory_reference_worldbook_select').val(config.bookName);
            await this.loadReferenceWorldBookEntries(config.bookName, config.entryIds || [], false);
        } else {
            this.referenceWorldBookData = null;
            $('#memory_reference_worldbook_entries').empty().append(this.buildEmNote('referenceWorldbookSelectFirst'));
        }
    }

    saveReferenceWorldBookSelection() {
        const config = this.getReferenceWorldBookSettings();
        config.enabled = $('#memory_reference_worldbook_enabled').prop('checked');
        config.bookName = $('#memory_reference_worldbook_select').val() || '';
        config.entryIds = $('#memory_reference_worldbook_entries input[type="checkbox"]:checked')
            .map((_, element) => String($(element).data('entryId')))
            .get();

        const snapshot = {
            enabled: !!config.enabled,
            bookName: String(config.bookName || '').trim(),
            entryIds: [...config.entryIds],
        };

        this.settings.selected_content.worldInfo = {
            enabled: snapshot.enabled,
            bookName: snapshot.bookName,
            entryIds: [...snapshot.entryIds],
        };
        this.saveCurrentScopedReferenceWorldBookSelection(snapshot);

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    async refreshReferenceWorldBookList(showToast = true) {
        try {
            const currentValue = $('#memory_reference_worldbook_select').val() || this.getReferenceWorldBookSettings().bookName || '';
            const response = await fetch('/api/settings/get', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.memoryService?.getRequestHeaders ? this.memoryService.getRequestHeaders() : {})
                },
                body: JSON.stringify({})
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const data = await response.json();
            const worldNames = (data.world_names || []).slice().sort((left, right) => left.localeCompare(right));
            const $select = $('#memory_reference_worldbook_select');
            $select.empty().append($('<option value=""></option>').text(tSummary('referenceWorldbookDefaultOption')));

            for (const name of worldNames) {
                $select.append(`<option value="${name}">${name}</option>`);
            }

            if (currentValue && worldNames.includes(currentValue)) {
                $select.val(currentValue);
            }

            if (showToast) {
                this.toastr?.success(tSummary('loadedReferenceWorldbooksCountText', { count: worldNames.length }));
            }
        } catch (error) {
            this.toastr?.error(tSummary('refreshRefWorldbooksFailed', { message: error.message }));
        }
    }

    async loadReferenceWorldBookEntries(bookName, selectedIds = null, showToast = false) {
        const $container = $('#memory_reference_worldbook_entries');
        if (!bookName) {
            this.referenceWorldBookData = null;
            $container.empty().append(this.buildEmNote('referenceWorldbookSelectFirst'));
            return;
        }

        try {
            const worldInfo = await loadWorldInfo(bookName);
            this.referenceWorldBookData = worldInfo;
            this.renderReferenceWorldBookEntries(worldInfo, selectedIds);
            if (showToast) {
                const count = Object.keys(worldInfo?.entries || {}).length;
                this.toastr?.success(tSummary('loadedWorldbookEntriesCountText', { count }));
            }
        } catch (error) {
            this.referenceWorldBookData = null;
            $container.empty().append(this.buildEmNote('readWorldbookFailedNote'));
            this.toastr?.error(tSummary('readRefWorldbookFailed', { message: error.message }));
        }
    }

    renderReferenceWorldBookEntries(worldInfo, selectedIds = null) {
        const $container = $('#memory_reference_worldbook_entries');
        $container.empty();

        const entries = Object.values(worldInfo?.entries || {}).sort((left, right) => {
            const leftOrder = left?.order || 0;
            const rightOrder = right?.order || 0;
            return rightOrder - leftOrder;
        });

        if (entries.length === 0) {
            $container.empty().append(this.buildEmNote('worldbookNoSelectableEntries'));
            return;
        }

        const selectedIdSet = new Set((selectedIds || this.getReferenceWorldBookSettings().entryIds || []).map(String));

        for (const entry of entries) {
            const entryId = String(entry.uid ?? '');
            const title = entry.comment || entry.key?.[0] || `UID ${entryId}`;

            const $wrapper = $('<label class="checkbox_label summarize-checkbox-secondary summarize-checkbox-like-specify memory-worldbook-entry-option"></label>');
            const $checkbox = $('<input type="checkbox" />')
                .attr('data-entry-id', entryId)
                .prop('checked', selectedIdSet.has(entryId));
            const $title = $('<span class="memory-worldbook-entry-title summarize-label-size-13"></span>').text(title);

            $wrapper.append($checkbox, $title);
            $container.append($wrapper);
        }
    }

    getSelectedReferenceWorldBookEntries() {
        const config = this.getReferenceWorldBookSettings();
        const selectedIdSet = new Set((config.entryIds || []).map(String));
        return Object.values(this.referenceWorldBookData?.entries || {})
            .filter(entry => selectedIdSet.has(String(entry.uid)));
    }

    resolveConfiguredMessageRange(totalCount, range) {
        if (!Number.isInteger(totalCount) || totalCount <= 0 || !range || typeof range !== 'object') {
            return null;
        }

        let start = Number.isInteger(range.start) ? range.start : 0;
        let end = Number.isInteger(range.end) ? range.end : -1;

        if (end === -1) {
            end = totalCount - 1;
        }

        start = Math.min(Math.max(start, 0), totalCount - 1);
        end = Math.min(Math.max(end, 0), totalCount - 1);

        if (start > end) {
            return null;
        }

        return { start, end };
    }

    async collectSummaryChatMessages(rangeOverride = null) {
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat || context.chat.length === 0) {
            return { messages: [], chatText: '', floorRange: null };
        }

        const chatSettings = this.settings?.selected_content?.chat || {};
        const rules = chatSettings.tag_rules || this.settings.tag_extraction_rules || [];
        const messageExclusionRules = this.settings?.message_exclusion_rules || [];
        const messageOptions = {
            includeHidden: chatSettings.include_hidden || false,
            types: chatSettings.types || { user: true, assistant: true },
            range: rangeOverride || chatSettings.range,
            newRanges: rangeOverride ? null : chatSettings.newRanges,
        };

        const configuredRange = this.resolveConfiguredMessageRange(context.chat.length, messageOptions.range);

        const messages = getMessages(context.chat, messageOptions);
        if (messages.length === 0) {
            return { messages: [], chatText: '', floorRange: null };
        }

        const indices = messages.map(message => message.index).sort((left, right) => left - right);
        const includedRange = {
            start: indices[0],
            end: indices[indices.length - 1],
        };
        const floorRange = {
            start: configuredRange?.start ?? includedRange.start,
            end: configuredRange?.end ?? includedRange.end,
            includedStart: includedRange.start,
            includedEnd: includedRange.end,
            count: messages.length,
        };

        const chatLines = messages.map(message => {
            const rawText = message.mes || message.text || '';
            const content = (message.index === 0 || message.is_user === true)
                ? rawText
                : extractTagContent(rawText, rules, this.settings.content_blacklist || []);

            const filteredContent = applyRegexExclusionRules(content, messageExclusionRules);
            if (!filteredContent) {
                return null;
            }

            const role = message.is_user ? 'USER' : 'AI';
            return `[${role}]: ${filteredContent}`;
        }).filter(Boolean);

        const chatText = chatLines.join('\n\n');
        if (!chatText) {
            return { messages: [], chatText: '', floorRange: null };
        }

        return { messages, chatText, floorRange };
    }

    async buildPromptMacroContext({ messages, floorRange, chatText }) {
        const context = this.getContext ? this.getContext() : getContext();
        const summaryWordCount = normalizeSummaryWordCount(
            $('#memory_summary_word_count').val()
            || this.settings.memory?.summaryWordCount
            || defaultMemorySettings.summaryWordCount,
        );
        const summaryLanguage = normalizeSummaryLanguage(
            $('#memory_summary_language').val()
            || this.settings.memory?.summaryLanguage
            || defaultMemorySettings.summaryLanguage,
            defaultMemorySettings.summaryLanguage,
        );
        const pastSummariesLimit = normalizePastSummariesLimit(
            $('#memory_past_summaries_limit').val()
            ?? this.settings.memory?.pastSummariesLimit
            ?? defaultMemorySettings.pastSummariesLimit,
            defaultMemorySettings.pastSummariesLimit,
        );
        const includePastSummaries = $('#memory_include_past_summaries').prop('checked')
            ?? (this.settings.memory?.includePastSummaries !== false);
        const characterFields = typeof context?.getCharacterCardFields === 'function'
            ? await context.getCharacterCardFields()
            : {};
        const selectedWorldBookConfig = this.getReferenceWorldBookSettings();
        const selectedWorldBookEntries = selectedWorldBookConfig.enabled ? this.getSelectedReferenceWorldBookEntries() : [];
        const selectedPastSummaries = includePastSummaries
            ? this.getSelectedPastSummariesForMacro(null, pastSummariesLimit)
            : [];

        const persona = [
            context?.name1 ? `${context.name1}` : '',
            characterFields?.persona ? `\n${characterFields.persona}` : '',
        ].filter(Boolean).join('\n\n').trim();

        const description = [
            context?.name2 ? `${context.name2}` : '',
            characterFields?.description ? `\n${characterFields.description}` : '',
            characterFields?.personality ? `\n${characterFields.personality}` : '',
            characterFields?.scenario ? `\n${characterFields.scenario}` : '',
            characterFields?.firstMessage ? `\n${characterFields.firstMessage}` : '',
            characterFields?.mesExamples ? `\n${characterFields.mesExamples}` : '',
            characterFields?.system ? `\n${characterFields.system}` : '',
            characterFields?.charDepthPrompt ? `\n${characterFields.charDepthPrompt}` : '',
            characterFields?.creatorNotes ? `\n${characterFields.creatorNotes}` : '',
        ].filter(Boolean).join('\n\n').trim();

        const worldbook = selectedWorldBookEntries.map(entry => {
            const title = entry.comment || entry.key?.[0] || `UID ${entry.uid}`;
            return `### ${title}\n${(entry.content || '').trim()}`.trim();
        }).join('\n\n').trim();

        const summaries = this.formatSummaryHistoryForMacro(selectedPastSummaries);
        const chatMessages = String(chatText || '').trim();
        const lengthHint = toLengthHint(summaryWordCount);

        return {
            persona,
            description,
            worldbook,
            summaries,
            chat_messages: chatMessages,
            length: lengthHint,
            language: summaryLanguage,
            // Legacy aliases for compatibility with existing custom templates.
            user_card: persona,
            character_card: description,
            selected_worldbook_entries: worldbook,
            past_summaries: summaries,
        };
    }

    isSummaryTemplateValueTruthy(value) {
        if (Array.isArray(value)) {
            return value.length > 0;
        }

        if (typeof value === 'boolean') {
            return value;
        }

        if (typeof value === 'number') {
            return Number.isFinite(value) && value !== 0;
        }

        return String(value ?? '').trim().length > 0;
    }

    renderSummaryTemplateIfBlocks(template, macroContext = {}) {
        const source = String(template ?? '');
        const tokenRegex = /{{\s*#if\s+([a-z_][a-z0-9_]*)\s*}}|{{\s*\/if\s*}}/gi;
        const frameStack = [{ key: null, openTag: '', chunks: [] }];
        let cursor = 0;

        for (let match = tokenRegex.exec(source); match; match = tokenRegex.exec(source)) {
            const currentFrame = frameStack[frameStack.length - 1];
            currentFrame.chunks.push(source.slice(cursor, match.index));
            cursor = tokenRegex.lastIndex;

            const openKey = match[1];
            if (openKey) {
                frameStack.push({
                    key: openKey.toLowerCase(),
                    openTag: match[0],
                    chunks: [],
                });
                continue;
            }

            if (frameStack.length === 1) {
                currentFrame.chunks.push(match[0]);
                continue;
            }

            const completedFrame = frameStack.pop();
            const blockContent = completedFrame.chunks.join('');
            const parentFrame = frameStack[frameStack.length - 1];
            const value = macroContext?.[completedFrame.key];

            if (this.isSummaryTemplateValueTruthy(value)) {
                parentFrame.chunks.push(blockContent);
            }
        }

        frameStack[frameStack.length - 1].chunks.push(source.slice(cursor));

        while (frameStack.length > 1) {
            const unfinishedFrame = frameStack.pop();
            const parentFrame = frameStack[frameStack.length - 1];
            parentFrame.chunks.push(`${unfinishedFrame.openTag}${unfinishedFrame.chunks.join('')}`);
        }

        return frameStack[0].chunks.join('');
    }

    renderSummaryTemplate(macroContext, templateOverride = null) {
        const template = templateOverride
            ?? ($('#memory_summary_format').val() || this.settings.memory?.summaryFormat || defaultMemorySettings.summaryFormat);
        const withIfBlocks = this.renderSummaryTemplateIfBlocks(template, macroContext);
        const rendered = withIfBlocks
            .replace(/{{\s*([a-z_][a-z0-9_]*)\s*}}/gi, (_, key) => {
                const value = macroContext?.[key.toLowerCase()];
                return value === undefined || value === null ? '' : String(value);
            })
            .replace(/\n{3,}/g, '\n\n')
            .trim();

        try {
            return substituteParamsExtended(rendered);
        } catch {
            return rendered;
        }
    }

    shouldPauseChatBeforeSummaryComplete() {
        return $('#memory_pause_chat_before_summary_complete').prop('checked')
            || !!this.settings?.memory?.pauseChatBeforeSummaryComplete;
    }

    setChatInputPaused(paused) {
        const selectors = ['#send_textarea', '#send_but'];

        if (paused) {
            if (this.chatInputDisabledState) {
                return;
            }

            this.chatInputDisabledState = selectors.map(selector => ({
                selector,
                disabled: $(selector).prop('disabled'),
            }));

            for (const selector of selectors) {
                $(selector).prop('disabled', true);
            }

            return;
        }

        if (!this.chatInputDisabledState) {
            return;
        }

        for (const item of this.chatInputDisabledState) {
            $(item.selector).prop('disabled', item.disabled);
        }

        this.chatInputDisabledState = null;
    }

    lockChatUntilSummaryComplete() {
        this.summaryPauseLockDepth += 1;
        if (this.summaryPauseLockDepth === 1) {
            this.setChatInputPaused(true);
        }
    }

    unlockChatAfterSummaryComplete() {
        this.summaryPauseLockDepth = Math.max(0, this.summaryPauseLockDepth - 1);
        if (this.summaryPauseLockDepth === 0) {
            this.setChatInputPaused(false);
        }
    }

    async sendSummaryRequest(prompt, options) {
        const shouldPause = this.shouldPauseChatBeforeSummaryComplete();
        if (shouldPause) {
            this.lockChatUntilSummaryComplete();
        }

        try {
            return await this.memoryService.sendMessage(prompt, options);
        } finally {
            if (shouldPause) {
                this.unlockChatAfterSummaryComplete();
            }
        }
    }

    // ===== UI 輔助方法 =====

    showLoading() {
        $('#memory_loading').show();
        $('#memory_output').val('');
        this.outputTokenRequestVersion += 1;
        this.setOutputTokenCountDisplay(null);
    }

    hideLoading() {
        $('#memory_loading').hide();
    }

    displayResponse(response) {
        $('#memory_output').val(response);
        this.refreshOutputTokenCount(response);
    }

    async copyOutputToClipboard() {
        const output = String($('#memory_output').val() || '').trim();
        if (!output) {
            this.toastr?.warning(tSummary('noAiReplyToCopy'));
            return;
        }

        try {
            const copied = await copyTextToClipboard(output);
            if (!copied) {
                throw new Error(tSummary('copyUnsupported'));
            }

            this.toastr?.success(tSummary('copiedAiReply'));
        } catch (error) {
            this.toastr?.error(tSummary('copyFailedToast', { message: error?.message || tSummary('unknownError') }));
        }
    }

    displayError(error) {
        this.toastr?.error(tSummary('sendFailed', { message: error.message }));
        $('#memory_output').val(tSummary('errorWithMessage', { message: error.message }));
        this.outputTokenRequestVersion += 1;
        this.setOutputTokenCountDisplay(null);
    }

    isValidSummaryResponse(response) {
        if (!response || typeof response !== 'string') return false;
        const trimmed = response.trim();
        if (trimmed.length < 50) return false;
        if (trimmed.length < 200) {
            const errorKeywords = ['error', 'Error', 'ERROR', '錯誤', '失敗', 'failed', 'unauthorized', 'invalid', 'forbidden', 'not found'];
            const lowerResponse = trimmed.toLowerCase();
            for (const keyword of errorKeywords) {
                if (lowerResponse.includes(keyword.toLowerCase())) return false;
            }
        }
        return true;
    }

    resetSummaryFormat() {
        $('#memory_summary_format').val(defaultMemorySettings.summaryFormat);
        this.saveApiConfig();
        this.toastr?.success(tSummary('resetFormatToast'));
    }

    async clearCurrentChatCacheWithConfirm() {
        const confirmed = window.confirm(tSummary('confirmClearChatCache'));
        if (!confirmed) {
            return;
        }

        this.removeCurrentScopedWorldBookSettings();
        this.removeCurrentScopedReferenceWorldBookSelection();
        this.removeCurrentScopedSpecifiedWorldBookSelection();
        this.removeCurrentScopedSummaryHistory();
        this.clearLastSummarizedFloor();

        if (this.settings?.selected_content) {
            this.settings.selected_content.worldInfo = {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }

        await this.applyChatScopedWorldBookSettings();
        this.updateAutoSummarizeStatus();
        this.updateSummaryHistoryCounter();
        this.toastr?.success(tSummary('clearCacheToast'));
    }

    async resetAllSettingsWithConfirm() {
        const confirmed = window.confirm(tSummary('confirmResetDefaults'));
        if (!confirmed) {
            return;
        }

        this.settings.memory = createDefaultMemorySettings();
        this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};
        this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};

        if (this.settings?.selected_content) {
            this.settings.selected_content.worldInfo = {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        this.removeCurrentScopedReferenceWorldBookSelection();
        this.removeCurrentScopedSpecifiedWorldBookSelection();
        this.removeCurrentScopedSummaryHistory();
        this.clearLastSummarizedFloor();

        await this.loadApiConfig();
        await this.applyChatScopedWorldBookSettings();
        this.updateAutoSummarizeStatus();
        this.updateSummaryHistoryCounter();

        const context = this.getContext ? this.getContext() : getContext();
        if (context?.extensionSettings?.summarize_enhanced) {
            context.extensionSettings.summarize_enhanced.memory = JSON.parse(JSON.stringify(this.settings.memory));
        }

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }

        this.displayResponse('');
        this.toastr?.success(tSummary('resetDefaultsToast'));
    }

    buildWorldBookInsertionSelection(position, role) {
        const resolvedPosition = normalizeWorldBookInsertionPosition(
            position,
            defaultMemorySettings.worldBookInsertionPosition,
        );
        const resolvedRole = normalizeWorldBookInsertionRole(
            role,
            defaultMemorySettings.worldBookInsertionRole,
        );

        if (resolvedPosition === 4) {
            return `${resolvedPosition}:${resolvedRole}`;
        }

        return String(resolvedPosition);
    }

    resolveWorldBookInsertionSelection(selectionValue = null) {
        const fallbackPosition = normalizeWorldBookInsertionPosition(
            this.settings?.memory?.worldBookInsertionPosition,
            defaultMemorySettings.worldBookInsertionPosition,
        );
        const fallbackRole = normalizeWorldBookInsertionRole(
            this.settings?.memory?.worldBookInsertionRole,
            defaultMemorySettings.worldBookInsertionRole,
        );

        const rawSelection = String(
            selectionValue
            ?? $('#memory_worldbook_insertion_position').val()
            ?? this.buildWorldBookInsertionSelection(fallbackPosition, fallbackRole),
        ).trim();

        const [positionText, roleText] = rawSelection.split(':');
        const position = normalizeWorldBookInsertionPosition(positionText, fallbackPosition);
        const role = normalizeWorldBookInsertionRole(roleText, fallbackRole);

        if (position !== 4) {
            return {
                value: String(position),
                position,
                role: fallbackRole,
            };
        }

        return {
            value: `${position}:${role}`,
            position,
            role,
        };
    }

    updateWorldBookInsertionDepthVisibility() {
        const isAtDepth = this.resolveWorldBookInsertionSelection().position === 4;
        $('#memory_worldbook_insertion_depth_settings').css('display', isAtDepth ? 'flex' : 'none');
        $('#memory_worldbook_insertion_depth').prop('disabled', !isAtDepth);
    }

    getWorldBookEntryConfig() {
        const insertionSelection = this.resolveWorldBookInsertionSelection();
        // 自動創建模式（未指定世界書）時預設連結至聊天；指定世界書時絕對不連結
        const specifiedBook = String($('#memory_worldbook_select').val() || '').trim();
        const linkToChat = !specifiedBook;

        return {
            linkToChat,
            createPrimaryKeyword: $('#memory_worldbook_create_primary_keyword').prop('checked'),
            primaryKeyword: String($('#memory_worldbook_primary_keyword').val() || '').trim(),
            entryState: $('#memory_worldbook_entry_state').val() || 'always',
            insertionPosition: insertionSelection.position,
            insertionRole: insertionSelection.role,
            insertionDepth: normalizeWorldBookInsertionDepth(
                $('#memory_worldbook_insertion_depth').val(),
                defaultMemorySettings.worldBookInsertionDepth,
            ),
            excludeRecursion: $('#memory_worldbook_exclude_recursion').prop('checked'),
            preventRecursion: $('#memory_worldbook_prevent_recursion').prop('checked'),
        };
    }

    // ===== 世界書管理 =====

    async createWorldBook(summaryTextOverride = null, floorRangeOverride = null) {
        const runTask = async () => {
            try {
                this.isCreatingWorldBook = true;
                const outputContent = String(
                    summaryTextOverride == null ? ($('#memory_output').val() || '') : summaryTextOverride,
                ).trim();
                const floorRange = floorRangeOverride && Number.isInteger(floorRangeOverride.start) && Number.isInteger(floorRangeOverride.end)
                    ? { ...floorRangeOverride }
                    : null;

                // 判斷世界書模式：根據是否有選擇指定世界書
                const specifiedName = String($('#memory_worldbook_select').val() || '').trim() || null;
                const entryConfig = this.getWorldBookEntryConfig();

                const result = await this.memoryService.createWorldBook(outputContent, floorRange, specifiedName, entryConfig);

                if (result.success) {
                    let successMessage = '';
                    if (result.isNewWorldBook) {
                        successMessage = tSummary('createdWorldbookSuccess', { name: result.name });
                        if (result.newEntry) successMessage += tSummary('worldbookFirstEntrySuffix');
                    } else {
                        successMessage = result.newEntry
                            ? tSummary('addedWorldbookEntry', { name: result.name })
                            : tSummary('worldbookAlreadyExists', { name: result.name });
                    }
                    if (result.boundToChatLore) successMessage += tSummary('worldbookBoundSuffix');
                    this.toastr?.success(successMessage);

                    if (this.eventSource && this.event_types) {
                        this.eventSource.emit(this.event_types.WORLDINFO_UPDATED, result.name, result.data);
                    }
                    await updateSillyTavernWorldInfoList();
                }
            } catch (error) {
                this.toastr?.error(tSummary('createWorldbookFailed', { message: error.message }));
            } finally {
                this.isCreatingWorldBook = false;
            }
        };

        const queuedTask = this.worldBookCreationQueue.then(runTask, runTask);
        this.worldBookCreationQueue = queuedTask.catch(() => { });
        return queuedTask;
    }

    async refreshWorldBookList() {
        try {
            const $select = $('#memory_worldbook_select');
            const currentValue = $select.val();
            $select.empty().append('<option value="">\u2014\u2014 \u4e0d\u6307\u5b9a\uff08\u81ea\u52d5\u5275\u5efa\uff09 \u2014\u2014</option>');

            const response = await fetch('/api/settings/get', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.memoryService?.getRequestHeaders ? this.memoryService.getRequestHeaders() : {})
                },
                body: JSON.stringify({})
            });

            if (response.ok) {
                const data = await response.json();
                const worldNames = data.world_names || [];
                worldNames.sort().forEach(name => {
                    $select.append(`<option value="${name}">${name}</option>`);
                });
                if (currentValue && worldNames.includes(currentValue)) {
                    $select.val(currentValue);
                }
                // 同步隱藏的 radio 和 link_to_chat
                const hasSpecified = !!String($select.val() || '').trim();
                $(`input[name="memory_worldbook_mode"][value="${hasSpecified ? 'specify' : 'auto'}"]`).prop('checked', true);
                $('#memory_worldbook_link_to_chat').prop('checked', !hasSpecified);
                this.toastr?.success(tSummary('loadedWorldbooksCountText', { count: worldNames.length }));
            }
        } catch (error) {
            this.toastr?.error(tSummary('refreshWorldbooksFailed', { message: error.message }));
        }
    }

    // ===== 自動總結 =====

    initializeChatFloorMonitor() {
        this.updateChatFloorCount();
        this.migrateLastSummarizedFloor();
    }

    migrateLastSummarizedFloor() {
        try {
            const existingValue = this.getLastSummarizedFloor();
            if (Number.isInteger(existingValue)) return;
            const globalValue = this.settings?.memory?.autoSummarize?.lastSummarizedFloor;
            if (globalValue && globalValue > 0) {
                const context = this.getContext ? this.getContext() : window.getContext?.();
                const currentFloor = context?.chat?.length - 1 || 0;
                if (globalValue <= currentFloor) {
                    this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, globalValue);
                }
            }
        } catch (error) { /* silent */ }
    }

    updateChatFloorCount() {
        try {
            const context = this.getContext ? this.getContext() : getContext();
            const floorElement = $('#memory_chat_floor_count');
            if (!context?.chat) { floorElement.text(tSummary('noChatLabel')); return; }
            const totalMessages = context.chat.length;
            const visibleMessages = context.chat.filter(msg => !msg.is_system).length;
            const latestFloor = totalMessages > 0 ? totalMessages - 1 : 0;
            floorElement.text(visibleMessages === totalMessages
                ? tSummary('floorStatusAll', { floor: latestFloor, total: totalMessages })
                : tSummary('floorStatusPartial', { floor: latestFloor, visible: visibleMessages, total: totalMessages }));
        } catch (error) {
            $('#memory_chat_floor_count').text(tSummary('errorLabel'));
        }
    }

    getAutoSummarizeConfig() {
        const interval = Math.max(1, Number.parseInt($('#memory_auto_summarize_interval').val(), 10) || DEFAULT_AUTO_SUMMARIZE_INTERVAL);
        const summarizeCount = Math.max(1, Number.parseInt($('#memory_auto_summarize_count').val(), 10) || DEFAULT_AUTO_SUMMARIZE_COUNT);
        const retainFloors = Math.max(0, Number.parseInt($('#memory_auto_summarize_retain_floors').val(), 10) || 0);

        return {
            interval,
            summarizeCount,
            retainFloors,
        };
    }

    calculateAutoSummaryRange(triggerFloor, summarizeCount, retainFloors) {
        if (!Number.isInteger(triggerFloor) || triggerFloor < 0) {
            return null;
        }

        const normalizedCount = Math.max(1, Number.parseInt(summarizeCount, 10) || DEFAULT_AUTO_SUMMARIZE_COUNT);
        const normalizedRetain = Math.max(0, Number.parseInt(retainFloors, 10) || 0);
        const retainBoundary = normalizedRetain > 0
            ? triggerFloor - normalizedRetain + 1
            : triggerFloor + 1;
        const end = retainBoundary - 1;

        if (end < 0) {
            return null;
        }

        const start = Math.max(0, end - normalizedCount + 1);
        return {
            start,
            end,
            retainBoundary,
            retainFloors: normalizedRetain,
            summarizeCount: normalizedCount,
        };
    }

    updateAutoSummarizeStatus() {
        const { interval, summarizeCount, retainFloors } = this.getAutoSummarizeConfig();
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat) {
            $('#memory_next_auto_summarize_floor').text('-');
            $('#memory_auto_summarize_retain_hint').text('');
            return;
        }
        const currentFloor = context.chat.length - 1;
        const lastSummarized = this.getLastSummarizedFloor();
        if (!Number.isInteger(lastSummarized) && this.settings?.memory?.autoSummarize?.enabled) {
            $('#memory_next_auto_summarize_floor').text(`#${currentFloor + interval}`);
            $('#memory_auto_summarize_retain_hint').text('');
            return;
        }
        const baseFloor = Number.isInteger(lastSummarized) ? lastSummarized : currentFloor;
        const nextTriggerFloor = baseFloor + interval;
        $('#memory_next_auto_summarize_floor').text(`#${nextTriggerFloor}`);

        const previewRange = this.calculateAutoSummaryRange(nextTriggerFloor, summarizeCount, retainFloors);
        if (!previewRange) {
            $('#memory_auto_summarize_retain_hint').text(
                tSummary('retainHintInsufficient', { retain: retainFloors }),
            );
            return;
        }

        if (retainFloors > 0) {
            $('#memory_auto_summarize_retain_hint').text(
                tSummary('retainHintBoundary', { boundary: previewRange.retainBoundary, start: previewRange.start, end: previewRange.end }),
            );
            return;
        }

        $('#memory_auto_summarize_retain_hint').text(
            tSummary('previewRangeText', { start: previewRange.start, end: previewRange.end }),
        );
    }

    async editNextAutoSummarizeFloor() {
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat) {
            this.toastr?.warning(tSummary('cannotSetNoContext'));
            return;
        }

        const interval = Number.parseInt($('#memory_auto_summarize_interval').val(), 10) || 10;
        const currentFloor = Math.max(0, context.chat.length - 1);
        const currentDisplay = String($('#memory_next_auto_summarize_floor').text() || '').replace(/[^\d-]/g, '');
        const parsedDisplay = Number.parseInt(currentDisplay, 10);
        const defaultFloor = Number.isInteger(parsedDisplay) && parsedDisplay >= 0
            ? parsedDisplay
            : (currentFloor + interval);

        const { callGenericPopup, POPUP_TYPE } = await import('../../../../../../popup.js');
        const promptHtml = $('<div style="margin-bottom: 8px;"></div>').text(tSummary('nextFloorPrompt'));
        const input = await callGenericPopup(
            promptHtml,
            POPUP_TYPE.INPUT,
            String(defaultFloor),
            { okButton: tSummary('popupApply'), cancelButton: tSummary('popupCancelButton'), rows: 1 },
        );

        if (input === null || input === undefined) {
            return;
        }

        const targetFloor = Number.parseInt(String(input).trim(), 10);
        if (!Number.isInteger(targetFloor) || targetFloor < 0) {
            this.toastr?.warning(tSummary('enterValidFloor'));
            return;
        }

        const targetFloorIndex = targetFloor;
        const recalculatedLastSummarized = targetFloorIndex - interval;
        this.setLastSummarizedFloor(recalculatedLastSummarized);
        this.updateAutoSummarizeStatus();

        if (targetFloorIndex <= currentFloor) {
            this.toastr?.info(tSummary('nextFloorSetInfo', { floor: targetFloor }));
            return;
        }

        this.toastr?.success(tSummary('nextFloorSetSuccess', { floor: targetFloor }));
    }

    resetAutoSummarize() {
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat) { this.toastr?.warning(tSummary('cannotResetNoContext')); return; }
        const currentFloor = context.chat.length - 1;
        this.setLastSummarizedFloor(currentFloor);
        this.updateAutoSummarizeStatus();
        const interval = this.getAutoSummarizeConfig().interval;
        this.toastr?.success(tSummary('resetSuccess', { floor: currentFloor + interval }));
    }

    async checkAutoSummarize() {
        try {
            if (!this.settings?.master_enabled) return;
            if (this.isAutoSummarizing) return;
            if (!this.settings?.memory?.autoSummarize?.enabled) return;

            const context = this.getContext ? this.getContext() : getContext();
            if (!context?.chat || context.chat.length < 2) return;

            const currentFloor = context.chat.length - 1;
            const { interval, summarizeCount } = this.getAutoSummarizeConfig();
            let lastSummarized = this.getLastSummarizedFloor();

            if (!Number.isInteger(lastSummarized)) {
                this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, currentFloor);
                return;
            }

            const nextTriggerFloor = lastSummarized + interval;
            if (currentFloor < nextTriggerFloor) return;

            const latestMessage = context.chat[currentFloor];
            if (!latestMessage || latestMessage.is_user) return;

            this.isAutoSummarizing = true;
            await this.performAutoSummarize(nextTriggerFloor, summarizeCount);
        } catch (error) {
            console.error('[MemoryUI] 自動總結檢查失敗:', error);
            this.isAutoSummarizing = false;
        }
    }

    async performAutoSummarize(triggerFloor, summarizeCount) {
        try {
            const settings = extension_settings.summarize_enhanced;
            const context = getContext();
            if (!settings.master_enabled) return;

            this.toastr?.info(tSummary('autoSummaryStarting'));

            const { retainFloors } = this.getAutoSummarizeConfig();
            const autoRange = this.calculateAutoSummaryRange(triggerFloor, summarizeCount, retainFloors);
            if (!autoRange) {
                this.toastr?.info(tSummary('autoSkipRetain', { retain: retainFloors }));
                return;
            }

            const startIndex = autoRange.start;
            const endIndex = autoRange.end;

            const { messages, chatText, floorRange } = await this.collectSummaryChatMessages({ start: startIndex, end: endIndex });

            if (messages.length === 0) {
                this.toastr?.warning(tSummary('autoNoContent'));
                return;
            }

            floorRange.isAutoSummarize = true;

            const resolvedApiSelection = this.resolveApiSourceSelection();
            const apiSource = resolvedApiSelection.apiSource;
            const apiConfig = this.getApiConfig(resolvedApiSelection);
            const macroContext = await this.buildPromptMacroContext({ messages, floorRange, chatText });
            const summaryFormat = this.renderSummaryTemplate(macroContext);

            const result = await this.sendSummaryRequest(summaryFormat, {
                apiSource,
                apiConfig,
            });

            if (result?.success) {
                const response = result.response || '';
                if (!response || response.trim().length < 2) {
                    this.toastr?.error(tSummary('autoEmptyFail'));
                    this.hideLoading();
                    return;
                }

                const createdSummaryItem = this.addSummaryHistoryItem(response, floorRange);
                this.updateSummaryHistoryCounter();

                const isValidResponse = this.isValidSummaryResponse(response);
                if (!isValidResponse) {
                    this.toastr?.warning(tSummary('autoTooShortSkip'));
                    return;
                }

                const autoCreate = $('#memory_auto_create_world_book').prop('checked')
                    || this.settings?.memory?.autoCreateWorldBook
                    || false;
                if (autoCreate) {
                    await this.createWorldBook(response, floorRange);
                }

                this.applyMemoryBankAutoAdd(createdSummaryItem);

                this.setLastSummarizedFloor(triggerFloor);
                this.toastr?.success(tSummary('autoSummaryDone', { start: startIndex, end: endIndex }));
                this.updateAutoSummarizeStatus();
                await this.hideFloorsIfEnabled(startIndex, endIndex);
            }
        } catch (error) {
            console.error('[MemoryUI] 自動總結失敗:', error);
            this.toastr?.error(tSummary('autoFailed', { message: error.message }));
            this.hideLoading();
        } finally {
            this.isAutoSummarizing = false;
        }
    }

    // ===== 壓縮總結 =====

    /**
     * 將多則記憶條目送交 API 二度壓縮，成功後建立一筆新條目（樓層範圍為被壓縮條目的聯集），並關閉原始條目。
     * 送出順序：壓縮總結提示詞 → 條目內容（僅文字，依 Order 由小到大）。
     * @returns {Promise<object|null>} 新建立的條目；失敗或取消時回傳 null
     */
    async compressSummaryEntries(targetItems = []) {
        if (this.isProcessing) {
            this.toastr?.warning(tSummary('compressBusyWarn'));
            return null;
        }

        if (!this.settings?.master_enabled) {
            this.toastr?.warning(tSummary('masterDisabledWarn'));
            return null;
        }

        const sources = sortItemsByOrder(targetItems.filter(item => String(item?.text || '').trim()));
        if (sources.length === 0) {
            this.toastr?.warning(tSummary('compressNothingToSend'));
            return null;
        }

        const snapshot = this.getActiveChatMetadataSnapshot();
        this.isProcessing = true;

        try {
            const placeholder = `__SE_COMPRESS_CONTENT_${Date.now().toString(36)}__`;
            const macroContext = await this.buildPromptMacroContext({ messages: [], floorRange: null, chatText: '' });
            macroContext[COMPRESS_CONTENT_MACRO_KEY] = placeholder;

            const compressTemplate = normalizeCompressPrompt(this.getMemoryBankConfig().compressPrompt);
            const renderedPrompt = this.renderSummaryTemplate(macroContext, compressTemplate);
            const prompt = composeCompressPrompt(renderedPrompt, buildCompressContent(sources), placeholder);

            const resolvedApiSelection = this.resolveApiSourceSelection();
            const apiConfig = this.getApiConfig(resolvedApiSelection);

            this.toastr?.info(tSummary('compressStart', { count: sources.length }));
            const result = await this.sendSummaryRequest(prompt, {
                apiSource: resolvedApiSelection.apiSource,
                apiConfig,
            });

            const responseText = String(result?.response || '').trim();
            if (!result?.success || !responseText) {
                this.toastr?.warning(tSummary('summaryEmptyWarn'));
                return null;
            }

            if (!this.canPersistChatMetadata(snapshot)) {
                this.toastr?.warning(tSummary('compressChatChangedWarn'));
                return null;
            }

            const created = this.addSummaryHistoryItem(responseText, mergeFloorRanges(sources));
            if (!created) {
                return null;
            }

            this.applyMemoryBankAutoAdd(created);

            // 壓縮結果沿用原始條目中最前面的 Order，原始條目關閉但保留，方便日後還原
            const sourceIds = new Set(sources.map(item => item.id));
            const minOrder = Math.min(...sources.map(item => (Number.isFinite(item.order) ? item.order : 100)));
            const now = Date.now();
            const nextHistory = this.getSummaryHistory().map(item => {
                if (item.id === created.id) {
                    return { ...item, order: minOrder };
                }
                if (sourceIds.has(item.id)) {
                    return { ...item, included: false, bankEnabled: false, updatedAt: now };
                }
                return item;
            });
            this.saveSummaryHistory(nextHistory);

            this.toastr?.success(tSummary('compressDone', {
                count: sources.length,
                label: this.getSummaryHistoryFloorLabel(created),
            }));
            return created;
        } catch (error) {
            console.error('[MemoryUI] 壓縮總結失敗:', error);
            this.toastr?.error(tSummary('compressFailed', { message: error.message }));
            return null;
        } finally {
            this.isProcessing = false;
        }
    }

    // ===== 樓層綁定（分支聊天） =====

    /**
     * 分支／檢查點聊天會完整繼承父聊天的記憶條目；開啟時移除綁定樓層已不存在的條目
     * （例如在 #20 分支：#0-#20 保留，#20-#40 移除）。同一個聊天只處理一次。
     */
    adoptBranchSummaryHistory() {
        try {
            if (!chat_metadata?.main_chat) {
                return false;
            }

            const context = this.getContext ? this.getContext() : getContext();
            const chatLength = Array.isArray(context?.chat) ? context.chat.length : 0;
            if (chatLength === 0) {
                return false;
            }

            const marker = `${chat_metadata.integrity || ''}|${this.normalizeChatId(context?.chatId || context?.getCurrentChatId?.())}`;
            if (this.getFromChatMetadata(CHAT_META_BRANCH_BINDING_KEY) === marker) {
                return false;
            }

            const { kept, removed } = pruneItemsForBranch(this.getSummaryHistory(), chatLength);
            this.saveSummaryHistory(kept);

            const lastSummarized = this.getLastSummarizedFloor();
            if (Number.isInteger(lastSummarized) && lastSummarized > chatLength - 1) {
                this.setLastSummarizedFloor(chatLength - 1);
            }

            this.saveToChatMetadata(CHAT_META_BRANCH_BINDING_KEY, marker);
            this.queueChatMetadataPersist();

            if (removed > 0) {
                this.toastr?.info(tSummary('branchEntriesPrunedToast', { count: removed }));
            }
            return removed > 0;
        } catch (error) {
            console.warn('[MemoryUI] 分支聊天條目樓層綁定處理失敗:', error);
            return false;
        }
    }

    // ===== 隱藏樓層 =====

    async hideFloorsIfEnabled(startIndex, endIndex) {
        try {
            if (!$('#memory_hide_floors_after_summary').prop('checked')) return;
            const context = this.getContext();
            if (!context?.chat) return;

            let hideCount = 0;
            for (let i = 0; i < context.chat.length; i++) {
                const msg = context.chat[i];
                const inRange = (!msg.is_user && i >= startIndex && i <= endIndex) ||
                    (msg.is_user && i >= Math.max(0, startIndex - 1) && i <= endIndex);
                if (inRange) {
                    hideCount++;
                    $(`#chat .mes[mesid="${i}"]`).attr('is_system', 'true');
                }
            }

            if (hideCount > 0) {
                if (typeof this.refreshSwipeButtons === 'function') this.refreshSwipeButtons();
                this.toastr?.info(tSummary('hideFloorsToast', { count: hideCount }));
            }
        } catch (error) {
            this.toastr?.error(tSummary('hideFloorsFailed', { message: error.message }));
        }
    }

    destroy() {
        this.invalidatePendingChatMetadataPersist();
        this.summaryPauseLockDepth = 0;
        this.setChatInputPaused(false);

        $('#memory_summarize_btn').off('click');
        $('#memory_api_source').off('change');
        $('#memory_st_connection_refresh_profiles').off('click');
        $('#memory_output_copy').off('click');
        $('#memory_view_summary_history').off('click');
        $('#memory_bank_button_settings').off('click');
        $('#memory_indep_auto_add').off('change');
        $('#memory_bank_position').off('change');
        $('#memory_bank_depth').off('change input');
        $('#memory_bank_prefix').off('change input');
        $('#memory_compress_prompt').off('change input');
        $('#reset_memory_compress_prompt').off('click');
        $('#memory_bank_create_primary_keyword').off('change input');
        $('#memory_bank_primary_keyword').off('change input');
        $('#memory_bank_entry_state').off('change input');
        $('#memory_reset_defaults').off('click');
        $('#memory_clear_chat_cache').off('click');
        $('#reset_memory_summary_format').off('click');
        $('#memory_auto_create_world_book').off('change');
        $('#memory_auto_summarize_enabled').off('change');
        $('#memory_auto_summarize_interval').off('change input');
        $('#memory_auto_summarize_count').off('change input');
        $('#memory_auto_summarize_retain_floors').off('change input');
        $('#memory_edit_next_auto_summarize_floor').off('click');
        $('#memory_reset_auto_summarize').off('click');
        $('#memory_reference_worldbook_enabled').off('change');
        $('#memory_reference_worldbook_select').off('change');
        $('#memory_reference_worldbook_refresh').off('click');
        $('#memory_reference_worldbook_entries').off('change', 'input[type="checkbox"]');
        $('input[name="memory_worldbook_mode"]').off('change');
        $('#memory_worldbook_select').off('change');
        $('#memory_worldbook_refresh_list').off('click');
        $('#memory_worldbook_link_to_chat').off('change input');
        $('#memory_worldbook_create_primary_keyword').off('change input');
        $('#memory_worldbook_primary_keyword').off('change input');
        $('#memory_worldbook_entry_state').off('change');
        $('#memory_worldbook_insertion_position').off('change');
        $('#memory_worldbook_insertion_depth').off('change input');
        if (this.eventBus) {
            this.eventBus.off('memory:message-start');
            this.eventBus.off('memory:message-complete');
            this.eventBus.off('memory:message-error');
        }

        if (this.eventSource && typeof this.eventSource.removeListener === 'function') {
            for (const [eventName, handler] of this.runtimeListeners) {
                this.eventSource.removeListener(eventName, handler);
            }
        }

        this.runtimeListeners = [];
        this.initialized = false;
    }
}

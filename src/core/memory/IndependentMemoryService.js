/**
 * Independent Memory Service（記憶庫注入引擎）
 * 條目資料已與「過往總結」合併，實際儲存於 MemoryUI 的 summaryHistory（chat_metadata + scoped cache），
 * 本服務僅透過 dependencies.entryStore 讀寫，不再擁有自己的持久化欄位。
 * 恆定/關鍵字/向量比對模式為每筆條目各自的設定；注入位置（含「巨集注入」）與注入前綴則為整個記憶庫共用。
 * 向量嵌入來源/模型直接沿用 SillyTavern「Vector Storage」擴充的設定（extension_settings.vectors）。
 */
import { substituteParams, setExtensionPrompt, extension_prompt_types, extension_prompt_roles } from '../../../../../../../script.js';
import { extension_settings } from '../../../../../../extensions.js';
import { parseRegexFromString, world_info_depth, world_info_budget, world_info_budget_cap } from '../../../../../../world-info.js';
import { tSummary } from '../../ui/i18n/summaryI18n.js';
import {
    INDEPENDENT_MEMORY_MODE,
    INDEPENDENT_MEMORY_POSITION,
} from './independentMemoryDefaults.js';

export const INDEPENDENT_MEMORY_GENERATE_INTERCEPTOR_NAME = 'summarizeEnhanced_independentMemory_rearrangeChat';
const EXTENSION_PROMPT_TAG_PREFIX = 'SE_INDEP_MEM';

const VECTOR_SOURCES_REQUIRING_CLIENT_EMBEDDINGS = new Set(['webllm', 'koboldcpp']);

function simpleStringHash(str) {
    const text = String(str || '');
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
        hash = (Math.imul(31, hash) + text.charCodeAt(i)) | 0;
    }
    // 轉為非負整數
    return hash >>> 0;
}

export class IndependentMemoryService {
    constructor(dependencies = {}) {
        this.getContext = dependencies.getContext;
        this.memoryService = dependencies.memoryService;
        this.entryStore = dependencies.entryStore;
        this.getRequestHeaders = dependencies.getRequestHeaders;
        this.settings = dependencies.settings;
        this.eventBus = dependencies.eventBus;

        // 追蹤目前有效的 extension prompt tag，供下次刷新時清除不再使用的 tag
        this.activePromptTags = new Set();
        // 向量比對為非同步作業，保存最新命中的條目供巨集在同步展開時使用。
        this.vectorMatchedEntryIds = new Set();
        this.vectorMatchedScopeKey = '';
        // 世界書查閱器（third-party）整合用：保存最近一次注入內容的合成群組，於 AI 訊息送達時消費一次。
        this.lastViewerGroup = null;
        // 搭乘官方世界書向量查詢所得的本庫命中結果（同一次生成中由我們的 interceptor 消費）
        this.piggybackResult = null;
        this.fetchHookInstalled = false;
    }

    // ===== 設定存取 =====

    isMasterEnabled() {
        return this.settings?.master_enabled !== false;
    }

    getIndependentMemorySettings() {
        if (!this.settings.memory || typeof this.settings.memory !== 'object') {
            return null;
        }
        return this.settings.memory.independentMemory || null;
    }

    // ===== 聊天綁定（僅用於向量集合 scope） =====

    getCurrentChatPersistBinding(context = null) {
        if (this.memoryService?.getCurrentChatPersistBinding) {
            return this.memoryService.getCurrentChatPersistBinding(context);
        }
        return { scopeKey: '', messageCount: 0 };
    }

    // ===== 條目讀寫（委派給合併後的過往總結／記憶庫儲存） =====

    getEntries(context = null) {
        if (!this.entryStore?.getEntries) {
            return [];
        }
        return this.entryStore.getEntries(context) || [];
    }

    saveEntries(entries = [], context = null) {
        if (!this.entryStore?.saveEntries) {
            return entries;
        }
        return this.entryStore.saveEntries(entries, context) || entries;
    }

    sortEntries(entries = []) {
        return [...entries].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    }

    /** 觸發機率骰值，語意與世界資訊條目的 probability 一致（100 恆定通過）。 */
    rollTriggerChance(entry) {
        const chance = Number(entry?.triggerChance ?? 100);
        if (!Number.isFinite(chance) || chance >= 100) {
            return true;
        }
        return Math.random() * 100 <= chance;
    }

    // ===== 向量（語意）比對 =====
    // topK / 分數門檻 / 查詢訊息數皆直接沿用 SillyTavern「Vector Storage」擴充的既有設定，不另外提供設定項。

    getVectorSettingsSource() {
        return extension_settings?.vectors || {};
    }

    getVectorSource() {
        return String(this.getVectorSettingsSource().source || 'transformers');
    }

    // 記憶庫歸類為世界書向量，topK 沿用官方世界書的「最大條目數」
    getVectorQueryParams() {
        const vectors = this.getVectorSettingsSource();
        const topK = Number.parseInt(vectors.max_entries, 10);
        const scoreThreshold = Number(vectors.score_threshold);
        const queryMessages = Number.parseInt(vectors.query, 10);

        return {
            topK: Number.isFinite(topK) && topK > 0 ? topK : 5,
            scoreThreshold: Number.isFinite(scoreThreshold) ? Math.min(1, Math.max(0, scoreThreshold)) : 0.25,
            queryMessages: Number.isFinite(queryMessages) && queryMessages > 0 ? queryMessages : 2,
        };
    }

    getVectorRequestBody(extraArgs = {}) {
        const vectors = this.getVectorSettingsSource();
        const source = this.getVectorSource();
        const body = { ...extraArgs };

        switch (source) {
            case 'electronhub':
                body.model = vectors.electronhub_model;
                break;
            case 'openrouter':
                body.model = vectors.openrouter_model;
                break;
            case 'togetherai':
                body.model = vectors.togetherai_model;
                break;
            case 'openai':
                body.model = vectors.openai_model;
                break;
            case 'cohere':
                body.model = vectors.cohere_model;
                break;
            case 'google':
            case 'makersuite':
            case 'palm':
                body.model = vectors.google_model;
                break;
            case 'chutes':
                body.model = vectors.chutes_model;
                break;
            case 'nanogpt':
                body.model = vectors.nanogpt_model;
                break;
            case 'siliconflow':
                body.model = vectors.siliconflow_model;
                break;
            case 'workers_ai':
                body.model = vectors.workers_ai_model || '@cf/baai/bge-m3';
                break;
            case 'vllm':
                body.model = vectors.vllm_model;
                break;
            default:
                break;
        }

        return body;
    }

    throwIfVectorSourceUnsupported() {
        const source = this.getVectorSource();
        if (VECTOR_SOURCES_REQUIRING_CLIENT_EMBEDDINGS.has(source)) {
            throw new Error(tSummary('vectorSourceUnsupported', { source }));
        }
    }

    getJsonHeaders() {
        return {
            ...(this.getRequestHeaders ? this.getRequestHeaders() : {}),
            'Content-Type': 'application/json',
        };
    }

    getCollectionId(scopeKey) {
        return `se-indep-mem-${simpleStringHash(scopeKey)}`;
    }

    async insertVectorItems(collectionId, items = []) {
        this.throwIfVectorSourceUnsupported();
        const response = await fetch('/api/vector/insert', {
            method: 'POST',
            headers: this.getJsonHeaders(),
            body: JSON.stringify({
                ...this.getVectorRequestBody(),
                collectionId,
                items,
                source: this.getVectorSource(),
            }),
        });

        if (!response.ok) {
            throw new Error(tSummary('vectorInsertFailed', { id: collectionId }));
        }
    }

    async deleteVectorItems(collectionId, hashes = []) {
        if (!Array.isArray(hashes) || hashes.length === 0) {
            return;
        }

        const response = await fetch('/api/vector/delete', {
            method: 'POST',
            headers: this.getJsonHeaders(),
            body: JSON.stringify({
                ...this.getVectorRequestBody(),
                collectionId,
                hashes,
                source: this.getVectorSource(),
            }),
        });

        if (!response.ok) {
            throw new Error(tSummary('vectorDeleteFailed', { id: collectionId }));
        }
    }

    async purgeVectorCollection(collectionId) {
        try {
            const response = await fetch('/api/vector/purge', {
                method: 'POST',
                headers: this.getJsonHeaders(),
                body: JSON.stringify({
                    ...this.getVectorRequestBody(),
                    collectionId,
                }),
            });
            return response.ok;
        } catch (error) {
            console.warn('[IndependentMemoryService] 清除向量集合失敗:', error);
            return false;
        }
    }

    /**
     * 清除目前聊天的向量集合，並移除所有條目上殘留的 vectorHash（例如條目比對模式切離「向量」時使用）。
     */
    async purgeVectorForCurrentChat(context = null) {
        const binding = this.getCurrentChatPersistBinding(context);
        if (!binding.scopeKey) {
            return;
        }

        const collectionId = this.getCollectionId(binding.scopeKey);
        await this.purgeVectorCollection(collectionId);

        const entries = this.getEntries(context).map(entry => ({ ...entry, vectorHash: null }));
        this.saveEntries(entries, context);
    }

    async queryCollection(collectionId, searchText, topK, threshold) {
        this.throwIfVectorSourceUnsupported();
        const response = await fetch('/api/vector/query', {
            method: 'POST',
            headers: this.getJsonHeaders(),
            body: JSON.stringify({
                ...this.getVectorRequestBody(),
                collectionId,
                searchText,
                topK,
                source: this.getVectorSource(),
                threshold,
            }),
        });

        if (!response.ok) {
            throw new Error(tSummary('vectorQueryFailed', { id: collectionId }));
        }

        const result = await response.json();
        // /query 回傳的 hashes 未套用門檻，只有 metadata 有
        return { hashes: (result?.metadata || []).map(item => Number(item?.hash)) };
    }

    // ===== 搭乘官方世界書向量查詢 =====
    // 官方 Vector Storage 的 interceptor（loading_order 100）先於本擴充執行，其世界書向量會送出 /api/vector/query-multi。
    // 將本庫集合附加進該請求，共用同一次查詢嵌入與「最大條目數」名額，避免重複呼叫向量 API。

    installVectorQueryPiggyback() {
        if (this.fetchHookInstalled || typeof globalThis.fetch !== 'function') {
            return;
        }
        this.fetchHookInstalled = true;

        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => {
            const url = typeof input === 'string' ? input : String(input?.url || '');
            if (!url.includes('/api/vector/query-multi') || typeof init?.body !== 'string') {
                return originalFetch(input, init);
            }

            let plan = null;
            try {
                plan = await this.preparePiggyback(JSON.parse(init.body));
            } catch (error) {
                console.warn('[IndependentMemoryService] 搭乘向量查詢準備失敗:', error);
            }
            if (!plan) {
                return originalFetch(input, init);
            }

            const response = await originalFetch(input, { ...init, body: JSON.stringify(plan.body) });
            if (!response.ok) {
                return response;
            }

            try {
                const data = await response.clone().json();
                this.piggybackResult = {
                    scopeKey: plan.scopeKey,
                    hashes: (data?.[plan.collectionId]?.hashes || []).map(Number),
                    at: Date.now(),
                };
                delete data[plan.collectionId];
                return new Response(JSON.stringify(data), {
                    status: response.status,
                    statusText: response.statusText,
                    headers: response.headers,
                });
            } catch {
                return response;
            }
        };
    }

    async preparePiggyback(body) {
        const independentMemory = this.getIndependentMemorySettings();
        if (!this.isMasterEnabled() || !independentMemory?.enabled) {
            return null;
        }

        const collectionIds = Array.isArray(body?.collectionIds) ? body.collectionIds : [];
        // 只搭乘官方世界書向量的查詢（集合名皆為 world_*）
        if (collectionIds.length === 0 || !collectionIds.every(id => String(id).startsWith('world_'))) {
            return null;
        }

        const context = this.getContext ? this.getContext() : null;
        const binding = this.getCurrentChatPersistBinding(context);
        if (!binding.scopeKey) {
            return null;
        }

        const vectorEntries = this.getEntries(context)
            .filter(entry => entry.bankEnabled && entry.text && entry.mode === INDEPENDENT_MEMORY_MODE.VECTOR);
        if (vectorEntries.length === 0) {
            return null;
        }

        // 查詢前先確保所有向量條目已寫入集合（內容未變時不會重寫）
        await this.syncAllVectorEntries(vectorEntries, context);

        const collectionId = this.getCollectionId(binding.scopeKey);
        return {
            body: { ...body, collectionIds: [...collectionIds, collectionId] },
            collectionId,
            scopeKey: binding.scopeKey,
        };
    }

    consumePiggybackResult(scopeKey) {
        const result = this.piggybackResult;
        this.piggybackResult = null;
        if (!result || result.scopeKey !== scopeKey || Date.now() - result.at > 120000) {
            return null;
        }
        return result;
    }

    /**
     * 將單一條目的內容同步至向量集合（新增/更新皆會重算雜湊）。
     * 內容未變更時不會重複寫入。
     */
    async syncEntryVector(entry, context = null) {
        const binding = this.getCurrentChatPersistBinding(context);
        if (!binding.scopeKey || !entry?.text) {
            return entry;
        }

        const collectionId = this.getCollectionId(binding.scopeKey);
        const newHash = simpleStringHash(entry.text);

        if (entry.vectorHash === newHash) {
            return entry;
        }

        const previousHash = entry.vectorHash;
        await this.insertVectorItems(collectionId, [{ hash: newHash, text: entry.text, index: 0 }]);

        if (previousHash && previousHash !== newHash) {
            await this.deleteVectorItems(collectionId, [previousHash]).catch(() => { });
        }

        return { ...entry, vectorHash: newHash };
    }

    async removeEntryVector(entry, context = null) {
        const binding = this.getCurrentChatPersistBinding(context);
        if (!binding.scopeKey || !entry?.vectorHash) {
            return;
        }

        const collectionId = this.getCollectionId(binding.scopeKey);
        await this.deleteVectorItems(collectionId, [entry.vectorHash]);
    }

    /**
     * 確保給定的條目內容都已同步至向量集合，回傳完整（含未變更）條目清單。
     */
    async syncAllVectorEntries(entriesToSync = [], context = null) {
        let allEntries = this.getEntries(context);

        if (!Array.isArray(entriesToSync) || entriesToSync.length === 0) {
            return allEntries;
        }

        let changed = false;

        for (const entry of entriesToSync) {
            try {
                const synced = await this.syncEntryVector(entry, context);
                if (synced.vectorHash !== entry.vectorHash) {
                    const idx = allEntries.findIndex(e => e.id === entry.id);
                    if (idx !== -1) {
                        allEntries[idx] = { ...allEntries[idx], vectorHash: synced.vectorHash };
                        changed = true;
                    }
                }
            } catch (error) {
                console.warn('[IndependentMemoryService] 向量同步條目失敗:', error);
            }
        }

        if (changed) {
            allEntries = this.saveEntries(allEntries, context);
        }

        return allEntries;
    }

    // ===== 關鍵字比對 =====

    buildRecentMessagesText(messages, count) {
        const chat = Array.isArray(messages) ? messages : [];
        const texts = chat
            .filter(msg => msg && !msg.is_system && msg.mes)
            .slice(-Math.max(1, count))
            .map(msg => substituteParams(String(msg.mes || '')));

        return texts.join('\n').trim();
    }

    entryMatchesKeywords(entry, scanText) {
        const keywords = Array.isArray(entry?.keywords) ? entry.keywords : [];
        if (keywords.length === 0 || !scanText) {
            return false;
        }

        const caseSensitive = !!entry.caseSensitive;
        const haystack = caseSensitive ? scanText : scanText.toLowerCase();

        return keywords.some(keyword => {
            // 支援 /pattern/flags 形式的完整 REGEX 關鍵字（與 SillyTavern 世界書的 key 語法一致，優先於其他比對選項）
            const keyRegex = parseRegexFromString(keyword);
            if (keyRegex) {
                return keyRegex.test(scanText);
            }

            const needle = caseSensitive ? keyword : keyword.toLowerCase();
            if (!needle) {
                return false;
            }

            if (entry.matchWholeWords) {
                try {
                    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const regex = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, caseSensitive ? 'u' : 'iu');
                    return regex.test(scanText);
                } catch {
                    return haystack.includes(needle);
                }
            }

            return haystack.includes(needle);
        });
    }

    // ===== Prompt 位置 / 前綴 / 注入 =====

    resolveBankPromptBucket(independentMemory) {
        switch (independentMemory.position) {
            case INDEPENDENT_MEMORY_POSITION.BEFORE_MAIN:
                return {
                    key: `${EXTENSION_PROMPT_TAG_PREFIX}::before_main`,
                    position: extension_prompt_types.BEFORE_PROMPT,
                    depth: 0,
                    role: extension_prompt_roles.SYSTEM,
                };
            case INDEPENDENT_MEMORY_POSITION.DEPTH:
                return {
                    key: `${EXTENSION_PROMPT_TAG_PREFIX}::depth::${independentMemory.depth}::${independentMemory.role}`,
                    position: extension_prompt_types.IN_CHAT,
                    depth: independentMemory.depth,
                    role: independentMemory.role,
                };
            case INDEPENDENT_MEMORY_POSITION.AFTER_MAIN:
            default:
                return {
                    key: `${EXTENSION_PROMPT_TAG_PREFIX}::after_main`,
                    position: extension_prompt_types.IN_PROMPT,
                    depth: 0,
                    role: extension_prompt_roles.SYSTEM,
                };
        }
    }

    clearAllPrompts() {
        for (const tag of this.activePromptTags) {
            setExtensionPrompt(tag, '', extension_prompt_types.IN_PROMPT, 0, false);
        }
        this.activePromptTags.clear();
    }

    /** 將注入前綴與條目內容編織成最終文字（前綴置於條目之前，條目之間以單一換行分隔）。 */
    composeMemoryText(prefix, entries) {
        const joined = entries.map(entry => entry.text).join('\n');
        const trimmedPrefix = String(prefix || '').trim();

        if (!trimmedPrefix) {
            return joined;
        }
        if (!joined) {
            return trimmedPrefix;
        }
        return `${trimmedPrefix}\n${joined}`;
    }

    /** 同步計算目前啟用中的記憶庫條目（恆定/關鍵字可同步判斷，向量比對則沿用最近一次非同步結果）。
     * 關鍵字與向量比對為並存關係：向量模式的條目若也設有自訂關鍵字，關鍵字命中同樣可觸發該條目。 */
    computeActiveEntriesSync(independentMemory, entries, scanText, scopeKey) {
        return entries.filter(entry => {
            let matched = false;
            if (entry.mode === INDEPENDENT_MEMORY_MODE.CONSTANT) {
                matched = true;
            } else if (Array.isArray(entry.keywords) && entry.keywords.length > 0 && this.entryMatchesKeywords(entry, scanText)) {
                matched = true;
            } else if (entry.mode === INDEPENDENT_MEMORY_MODE.VECTOR) {
                matched = scopeKey === this.vectorMatchedScopeKey && this.vectorMatchedEntryIds.has(entry.id);
            }
            return matched && this.rollTriggerChance(entry);
        });
    }

    /**
     * 供 {{independent_memory}} 巨集同步讀取目前生效的記憶內容。
     * 僅在「啟用記憶庫注入」開啟且注入位置設為「巨集注入」時才會回傳內容，其餘情況一律回傳空字串。
     * 注意：巨集展開必須同步完成，無法如 refreshActivePrompts() 般以非同步 tokenizer 套用世界資訊預算裁切，
     * 故此路徑（僅限「巨集注入」位置）不受世界資訊預算上限規範；其餘注入位置皆已套用。
     */
    getMacroContent() {
        const independentMemory = this.getIndependentMemorySettings();
        if (!this.isMasterEnabled() || !independentMemory?.enabled || independentMemory.position !== INDEPENDENT_MEMORY_POSITION.MACRO) {
            return '';
        }

        const context = this.getContext ? this.getContext() : null;
        const binding = this.getCurrentChatPersistBinding(context);
        const entries = this.getEntries(context).filter(entry => entry.bankEnabled && entry.text);
        // 關鍵字掃描深度直接沙用 SillyTavern 世界信息的全域掃描深度設定，與官方功能保持一致
        const scanText = this.buildRecentMessagesText(context?.chat, world_info_depth);
        const activeEntries = this.sortEntries(this.computeActiveEntriesSync(independentMemory, entries, scanText, binding.scopeKey));

        return this.composeMemoryText(independentMemory.prefix, activeEntries);
    }

    /** 供第三方「世界書查閱器」擴充讀取最近一次注入內容的合成群組（消費一次即清空）。 */
    consumeViewerGroup() {
        const group = this.lastViewerGroup;
        this.lastViewerGroup = null;
        return group || null;
    }

    /** 名稱優先使用自訂名稱，否則回退為樓層範圍（與世界書條目命名邏輯一致）。 */
    resolveEntryDisplayName(entry) {
        const customName = String(entry?.displayName || '').trim();
        if (customName) {
            return customName;
        }

        const range = entry?.floorRange;
        if (Number.isInteger(range?.start) && Number.isInteger(range?.end)) {
            return range.start === range.end ? `#${range.start}` : `#${range.start}-#${range.end}`;
        }

        return tSummary('unmarkedMessageRange');
    }

    /** 建立符合 world-info 觸發查閱器預期形狀的合成群組，讓記憶庫條目也能被查閱器檢視（不會真的寫入世界資訊）。 */
    buildViewerGroup(independentMemory, activeEntries) {
        if (!Array.isArray(activeEntries) || activeEntries.length === 0) {
            return null;
        }

        const isDepth = independentMemory.position === INDEPENDENT_MEMORY_POSITION.DEPTH;
        const viewerPosition = isDepth ? 4 : 1;
        const roleLabelMap = { 0: 'system', 1: 'user', 2: 'assistant' };
        const modeIconMap = {
            [INDEPENDENT_MEMORY_MODE.VECTOR]: '🔗',
            [INDEPENDENT_MEMORY_MODE.KEYWORD]: '🟢',
            [INDEPENDENT_MEMORY_MODE.CONSTANT]: '🔵',
        };

        const bankName = tSummary('viewSummaryHistoryLabel');
        const entries = activeEntries.map((entry, index) => ({
            uid: `mem_${entry.id}`,
            world: bankName,
            worldName: bankName,
            entryName: this.resolveEntryDisplayName(entry),
            sourceKey: null,
            sourceName: bankName,
            statusEmoji: modeIconMap[entry.mode] || '🔵',
            statusName: '',
            content: entry.text,
            keys: entry.mode === INDEPENDENT_MEMORY_MODE.KEYWORD && Array.isArray(entry.keywords) && entry.keywords.length > 0
                ? entry.keywords.join(', ')
                : null,
            secondaryKeys: null,
            selectiveLogicName: null,
            selectiveLogic: null,
            depth: isDepth ? independentMemory.depth : null,
            displayDepth: isDepth ? independentMemory.depth : null,
            roleDepthTag: null,
            role: roleLabelMap[independentMemory.role] ?? 'system',
            sourceType: 1,
            worldOrder: entry.order ?? index,
        }));

        return {
            position: viewerPosition,
            positionName: isDepth ? tSummary('depthLabel') : tSummary('posAfterChar'),
            positionEmoji: isDepth ? '💉' : '📙',
            entries,
        };
    }

    /**
     * 依 SillyTavern 世界資訊的「預算上限／上下文百分比」規則，裁切恆定／關鍵字模式的記憶庫條目，
     * 使其與世界書條目一樣受到相同的注入數量限制（避免同時觸發過多世界書 + 記憶條目時把提示詞塞爆）。
     * 注意：向量模式條目完全不受此預算限制，一律保留——向量比對本身已由「Vector Storage」擴充的
     * topK／分數門檻／查詢訊息數獨立管理，查詢與注入數量皆與世界資訊掃描規範無關。
     * 裁切邏輯／溢出即停止的規則刻意與 world-info.js 的 checkWorldInfo() 保持一致。
     * @param {Array<object>} entries 已依 order 排序、且不含向量模式的候選條目
     * @param {number} maxContextSize 本次生成的最大上下文 token 數（由 generate interceptor 的 contextSize 參數提供）
     * @returns {Promise<Array<object>>} 預算內可保留的條目（保持原順序）
     */
    async applyWorldInfoBudgetToEntries(entries, maxContextSize) {
        if (!Array.isArray(entries) || entries.length === 0) {
            return entries;
        }

        const maxContext = Number(maxContextSize);
        if (!Number.isFinite(maxContext) || maxContext <= 0) {
            // 取不到有效的上下文長度時不裁切，避免誤刪內容
            return entries;
        }

        const context = this.getContext ? this.getContext() : null;
        const countTokens = typeof context?.getTokenCountAsync === 'function'
            ? context.getTokenCountAsync.bind(context)
            : null;
        if (!countTokens) {
            return entries;
        }

        let budget = Math.round(world_info_budget * maxContext / 100) || 1;
        if (world_info_budget_cap > 0 && budget > world_info_budget_cap) {
            budget = world_info_budget_cap;
        }

        const kept = [];
        let accumulatedText = '';
        for (const entry of entries) {
            const candidateText = `${accumulatedText}${entry.text}\n`;
            let tokenCount = 0;
            try {
                tokenCount = await countTokens(candidateText, 0);
            } catch {
                tokenCount = 0;
            }

            if (tokenCount >= budget) {
                console.debug(`[IndependentMemoryService] 世界資訊預算 ${budget} 已滿，停止繼續納入記憶庫條目`);
                break;
            }

            accumulatedText = candidateText;
            kept.push(entry);
        }

        return kept;
    }

    /**
     * 產生 SillyTavern generate interceptor 所需的函式（於每次生成前重新計算並注入 prompt）。
     */
    async refreshActivePrompts(chat, contextSize, _abort, type) {
        try {
            if (type === 'quiet') {
                return;
            }

            const independentMemory = this.getIndependentMemorySettings();
            const context = this.getContext ? this.getContext() : null;
            const messages = Array.isArray(chat) ? chat : context?.chat;

            if (!this.isMasterEnabled() || !independentMemory?.enabled) {
                this.piggybackResult = null;
                this.clearAllPrompts();
                this.vectorMatchedEntryIds.clear();
                this.vectorMatchedScopeKey = '';
                this.lastViewerGroup = null;
                return;
            }

            let entries = this.getEntries(context);
            const enabledEntries = entries.filter(e => e.bankEnabled && e.text);

            if (enabledEntries.length === 0) {
                this.clearAllPrompts();
                this.vectorMatchedEntryIds.clear();
                this.vectorMatchedScopeKey = '';
                this.lastViewerGroup = null;
                return;
            }

            // 關鍵字與向量比對為並存關係：以 Map 依 id 去重，避免同一條目因兩種方式都命中而重複注入。
            const activeEntryMap = new Map();
            for (const entry of enabledEntries) {
                if (entry.mode === INDEPENDENT_MEMORY_MODE.CONSTANT) {
                    activeEntryMap.set(entry.id, entry);
                }
            }

            // 關鍵字掃描深度直接沿用 SillyTavern 世界資訊的全域掃描深度設定，與官方功能保持一致
            const scanText = this.buildRecentMessagesText(messages, world_info_depth);
            for (const entry of enabledEntries) {
                if (entry.mode === INDEPENDENT_MEMORY_MODE.CONSTANT) {
                    continue;
                }
                if (Array.isArray(entry.keywords) && entry.keywords.length > 0 && this.entryMatchesKeywords(entry, scanText)) {
                    activeEntryMap.set(entry.id, entry);
                }
            }

            const vectorEntries = enabledEntries.filter(entry => entry.mode === INDEPENDENT_MEMORY_MODE.VECTOR);
            this.vectorMatchedEntryIds.clear();
            this.vectorMatchedScopeKey = '';
            const piggyback = this.consumePiggybackResult(this.getCurrentChatPersistBinding(context).scopeKey);

            if (vectorEntries.length > 0) {
                try {
                    entries = await this.syncAllVectorEntries(vectorEntries, context);
                    const binding = this.getCurrentChatPersistBinding(context);
                    const collectionId = this.getCollectionId(binding.scopeKey);
                    const { topK, scoreThreshold, queryMessages } = this.getVectorQueryParams();
                    const queryText = piggyback ? '' : this.buildRecentMessagesText(messages, queryMessages);

                    if (binding.scopeKey && (piggyback || queryText)) {
                        // 官方世界書向量已帶上本庫查詢時直接使用其結果，否則才自行查詢
                        const results = piggyback || await this.queryCollection(collectionId, queryText, topK, scoreThreshold);
                        const matchedHashes = new Set(results?.hashes || []);
                        const matchedEntries = entries.filter(entry =>
                            entry.bankEnabled
                            && entry.text
                            && entry.mode === INDEPENDENT_MEMORY_MODE.VECTOR
                            && entry.vectorHash
                            && matchedHashes.has(entry.vectorHash),
                        );
                        for (const entry of matchedEntries) {
                            activeEntryMap.set(entry.id, entry);
                        }
                        this.vectorMatchedEntryIds = new Set(matchedEntries.map(entry => entry.id));
                        this.vectorMatchedScopeKey = binding.scopeKey;
                    }
                } catch (error) {
                    console.warn('[IndependentMemoryService] 向量比對失敗:', error);
                }
            }

            const sortedActive = this.sortEntries(Array.from(activeEntryMap.values()).filter(entry => this.rollTriggerChance(entry)));

            // 恆定／關鍵字條目套用與世界書相同的預算上限／上下文百分比設定（各自獨立換算，非與世界書共用同一計數池）；
            // 向量模式條目不受此限制，一律保留，僅由向量設定的 topK／分數門檻管理。
            const budgetExemptEntries = sortedActive.filter(entry => entry.mode === INDEPENDENT_MEMORY_MODE.VECTOR);
            const budgetSubjectEntries = sortedActive.filter(entry => entry.mode !== INDEPENDENT_MEMORY_MODE.VECTOR);
            const keptBudgetEntries = await this.applyWorldInfoBudgetToEntries(budgetSubjectEntries, contextSize);
            const keptIds = new Set([...keptBudgetEntries, ...budgetExemptEntries].map(entry => entry.id));
            const finalActive = sortedActive.filter(entry => keptIds.has(entry.id));

            this.lastViewerGroup = this.buildViewerGroup(independentMemory, finalActive);

            if (independentMemory.position === INDEPENDENT_MEMORY_POSITION.MACRO) {
                // 注入位置為「巨集注入」時，交由使用者自行以 {{independent_memory}} 放置，不自動注入。
                this.clearAllPrompts();
                return;
            }

            const joinedText = this.composeMemoryText(independentMemory.prefix, finalActive);
            const bucket = this.resolveBankPromptBucket(independentMemory);
            setExtensionPrompt(bucket.key, joinedText, bucket.position, bucket.depth, false, bucket.role);

            for (const tag of this.activePromptTags) {
                if (tag !== bucket.key) {
                    setExtensionPrompt(tag, '', extension_prompt_types.IN_PROMPT, 0, false);
                }
            }
            this.activePromptTags = new Set([bucket.key]);
        } catch (error) {
            console.error('[IndependentMemoryService] 刷新記憶庫 prompt 失敗:', error);
        }
    }
}

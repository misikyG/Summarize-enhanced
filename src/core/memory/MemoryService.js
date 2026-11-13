/**
 * Memory Service
 * 處理總結功能的核心業務邏輯
 * 僅支援 ST 共用 API 連線檔。
 */
import { chat_metadata, saveMetadata } from '../../../../../../../script.js';
import { createWorldInfoEntry, saveWorldInfo } from '../../../../../../world-info.js';
import { tSummary } from '../../ui/i18n/summaryI18n.js';

const REQUEST_TIMEOUT_MS = 150000;
const WORLD_INFO_POSITION = {
    before: 0,
    after: 1,
    ANTop: 2,
    ANBottom: 3,
    atDepth: 4,
    EMTop: 5,
    EMBottom: 6,
};
const EXTENSION_PROMPT_ROLE = {
    SYSTEM: 0,
    USER: 1,
    ASSISTANT: 2,
};
const DEFAULT_WORLD_INFO_DEPTH = 4;
const MAX_WORLD_INFO_DEPTH = 1000;

const MODEL_KEY_BY_SOURCE = {
    openai: 'openai_model',
    claude: 'claude_model',
    openrouter: 'openrouter_model',
    google: 'google_model',
    gemini: 'gemini_model',
    google_ai_studio: 'google_model',
    makersuite: 'google_model',
    vertexai: 'vertexai_model',
    mistralai: 'mistralai_model',
    cohere: 'cohere_model',
    perplexity: 'perplexity_model',
    groq: 'groq_model',
    deepseek: 'deepseek_model',
    xai: 'xai_model',
    nanogpt: 'nanogpt_model',
    chutes: 'chutes_model',
    electronhub: 'electronhub_model',
    aimlapi: 'aimlapi_model',
    pollinations: 'pollinations_model',
    moonshot: 'moonshot_model',
    fireworks: 'fireworks_model',
    cometapi: 'cometapi_model',
    azure_openai: 'azure_openai_model',
    zai: 'zai_model',
    siliconflow: 'siliconflow_model',
    workers_ai: 'workers_ai_model',
    custom: 'custom_model',
};

const SOURCE_ALIASES = {
    google: 'makersuite',
    gemini: 'makersuite',
    googleaistudio: 'makersuite',
    google_ai_studio: 'makersuite',
    ai_studio: 'makersuite',
    vertex: 'vertexai',
    workersai: 'workers_ai',
    cloudflare_workers_ai: 'workers_ai',
    azure: 'azure_openai',
    azureopenai: 'azure_openai',
};

const GOOGLE_SOURCE_ALIASES = new Set([
    'makersuite',
    'google',
    'gemini',
    'google_ai_studio',
    'googleaistudio',
    'ai_studio',
]);

const PRESET_RUNTIME_SETTINGS_KEYS = [
    'openai_max_context',
    'openai_max_tokens',
    'temp_openai',
    'top_k_openai',
    'top_p_openai',
    'pres_pen_openai',
    'freq_pen_openai',
    'top_a_openai',
    'min_p_openai',
    'repetition_penalty_openai',
];

export class MemoryService {
    constructor(dependencies = {}) {
        this.getContext = dependencies.getContext;
        this.eventBus = dependencies.eventBus;
        this.getRequestHeaders = dependencies.getRequestHeaders;
        this.dependencies = dependencies;
    }

    normalizeChatId(chatId) {
        return String(chatId || '').trim().replace(/\.jsonl$/i, '');
    }

    getCurrentChatPersistBinding(context = null) {
        const runtimeContext = context || (this.getContext ? this.getContext() : window.getContext?.());
        const chatId = this.normalizeChatId(runtimeContext?.chatId || runtimeContext?.getCurrentChatId?.());
        const chat = Array.isArray(runtimeContext?.chat) ? runtimeContext.chat : null;
        const groupId = String(runtimeContext?.groupId || '').trim();

        if (groupId) {
            return {
                scopeKey: chatId ? `group:${encodeURIComponent(groupId)}:${encodeURIComponent(chatId)}` : '',
                messageCount: chat?.length ?? 0,
            };
        }

        const characterId = Number(runtimeContext?.characterId);
        const characters = Array.isArray(runtimeContext?.characters) ? runtimeContext.characters : [];
        const avatar = String(characters?.[characterId]?.avatar || '').trim();
        const ownerId = avatar || `chid-${Number.isInteger(characterId) ? characterId : 'unknown'}`;

        return {
            scopeKey: chatId ? `char:${encodeURIComponent(ownerId)}:${encodeURIComponent(chatId)}` : '',
            messageCount: chat?.length ?? 0,
        };
    }

    canPersistChatMetadata(binding = null, context = null) {
        const expected = binding && typeof binding === 'object'
            ? binding
            : this.getCurrentChatPersistBinding(context);
        const current = this.getCurrentChatPersistBinding();

        if (!expected?.scopeKey || !current.scopeKey) {
            return false;
        }

        if (expected.scopeKey !== current.scopeKey) {
            return false;
        }

        return current.messageCount > 0;
    }

    /**
     * 發送總結請求並回傳結果。
     */
    async sendMessage(prompt, options = {}) {
        const {
            apiSource = 'st_api',
            apiConfig = {},
            maxTokens = null,
        } = options;

        try {
            this.eventBus?.emit('memory:message-start', { prompt, options });

            if (apiSource !== 'st_api') {
                throw new Error(tSummary('unsupportedApiSource', { source: apiSource }));
            }

            const response = await this.callSTSharedAPI(prompt, apiConfig, maxTokens);

            this.eventBus?.emit('memory:message-complete', {
                prompt,
                response,
            });

            return {
                success: true,
                response,
            };
        } catch (error) {
            this.eventBus?.emit('memory:message-error', { prompt, error });
            throw error;
        }
    }

    /**
     * 保持單一 user message，避免額外 role 上下文干擾總結結果。
     */
    buildSummaryMessages(prompt) {
        return [{
            role: 'user',
            content: String(prompt || '').trim(),
        }];
    }

    normalizeSourceName(source = '') {
        const raw = String(source || '').trim().toLowerCase();
        if (!raw) {
            return '';
        }

        const compact = raw.replace(/[-\s]+/g, '_');
        return SOURCE_ALIASES[compact] || compact;
    }

    resolveRuntimeChatCompletionSource(source, chatCompletionSources = {}) {
        const normalized = this.normalizeSourceName(source);
        if (!normalized) {
            return '';
        }

        const availableSources = new Set(
            Object.values(chatCompletionSources || {})
                .map(item => this.normalizeSourceName(item))
                .filter(Boolean),
        );

        if (availableSources.size === 0) {
            return normalized;
        }

        if (availableSources.has(normalized)) {
            return normalized;
        }

        if (GOOGLE_SOURCE_ALIASES.has(normalized)) {
            if (availableSources.has('gemini')) {
                return 'gemini';
            }

            if (availableSources.has('makersuite')) {
                return 'makersuite';
            }
        }

        if (normalized === 'makersuite' && availableSources.has('gemini')) {
            return 'gemini';
        }

        if (normalized === 'gemini' && availableSources.has('makersuite')) {
            return 'makersuite';
        }

        return normalized;
    }

    getModelKeyCandidatesForSource(source = '') {
        const normalized = this.normalizeSourceName(source);
        if (!normalized) {
            return [];
        }

        if (GOOGLE_SOURCE_ALIASES.has(normalized)) {
            return ['google_model', 'gemini_model'];
        }

        const modelKey = MODEL_KEY_BY_SOURCE[normalized];
        return modelKey ? [modelKey] : [];
    }

    readFirstNonEmptySetting(settings = {}, keys = []) {
        for (const key of keys) {
            const value = String(settings?.[key] || '').trim();
            if (value) {
                return value;
            }
        }

        return '';
    }

    resolveModelForSettings(settings = {}, options = {}) {
        const {
            getChatCompletionModel,
            fallbackProfileModel = '',
        } = options;

        const source = this.normalizeSourceName(settings?.chat_completion_source);
        const sourceModel = this.readFirstNonEmptySetting(settings, this.getModelKeyCandidatesForSource(source));
        if (sourceModel) {
            return sourceModel;
        }

        const profileModel = String(fallbackProfileModel || '').trim();
        if (profileModel) {
            return profileModel;
        }

        if (typeof getChatCompletionModel === 'function') {
            try {
                const resolvedByCore = String(getChatCompletionModel(settings) || '').trim();
                if (resolvedByCore) {
                    return resolvedByCore;
                }
            } catch {
                // Ignore and continue fallback resolution.
            }
        }

        const fallbackKeys = [...new Set([...Object.values(MODEL_KEY_BY_SOURCE), 'model'])];
        return this.readFirstNonEmptySetting(settings, fallbackKeys);
    }

    toFiniteNumber(value, fallback = null) {
        const number = Number(value);
        if (!Number.isFinite(number)) {
            return fallback;
        }

        return number;
    }

    toPositiveInteger(value, fallback = null) {
        const number = Number(value);
        if (!Number.isInteger(number) || number <= 0) {
            return fallback;
        }

        return number;
    }

    extractGenerationControls(settings = {}) {
        return {
            contextLength: this.toPositiveInteger(settings.openai_max_context),
            maxResponseLength: this.toPositiveInteger(settings.openai_max_tokens),
            temperature: this.toFiniteNumber(settings.temp_openai, 1),
            topK: this.toFiniteNumber(settings.top_k_openai),
            topP: this.toFiniteNumber(settings.top_p_openai),
            presencePenalty: this.toFiniteNumber(settings.pres_pen_openai),
            frequencyPenalty: this.toFiniteNumber(settings.freq_pen_openai),
            topA: this.toFiniteNumber(settings.top_a_openai),
            minP: this.toFiniteNumber(settings.min_p_openai),
            repetitionPenalty: this.toFiniteNumber(settings.repetition_penalty_openai),
        };
    }

    findPresetSettingsByName(presetName, settingNameMap = {}, presetList = []) {
        const target = String(presetName || '').trim();
        if (!target) {
            return null;
        }

        if (Array.isArray(settingNameMap)) {
            const index = settingNameMap.indexOf(target);
            if (index >= 0 && Array.isArray(presetList)) {
                return presetList[index] || null;
            }
        }

        if (settingNameMap && typeof settingNameMap === 'object') {
            const index = settingNameMap[target];
            if (Number.isInteger(index) && Array.isArray(presetList)) {
                return presetList[index] || null;
            }
        }

        if (Array.isArray(presetList)) {
            return presetList.find(item => String(item?.name || '').trim() === target) || null;
        }

        return null;
    }

    applySafePresetRuntimeSettings(effectiveSettings, presetSettings = {}) {
        if (!effectiveSettings || typeof effectiveSettings !== 'object') {
            return;
        }

        for (const key of PRESET_RUNTIME_SETTINGS_KEYS) {
            if (Object.prototype.hasOwnProperty.call(presetSettings, key)) {
                effectiveSettings[key] = presetSettings[key];
            }
        }
    }

    extractStConnectionRequestFields(settings = {}) {
        const secretId = String(settings?.secret_id || settings?.['secret-id'] || '').trim();
        const source = this.normalizeSourceName(settings.chat_completion_source) || String(settings.chat_completion_source || '').trim();
        return {
            chat_completion_source: source,
            reverse_proxy: settings.reverse_proxy || '',
            proxy_password: settings.proxy_password || '',
            custom_url: settings.custom_url || '',
            custom_include_headers: settings.custom_include_headers || '',
            custom_include_body: settings.custom_include_body || '',
            custom_exclude_body: settings.custom_exclude_body || '',
            custom_prompt_post_processing: settings.custom_prompt_post_processing || 'strict',
            openrouter_providers: settings.openrouter_providers || [],
            openrouter_quantizations: settings.openrouter_quantizations || [],
            openrouter_allow_fallbacks: settings.openrouter_allow_fallbacks,
            openrouter_middleout: settings.openrouter_middleout,
            openrouter_use_fallback: settings.openrouter_use_fallback,
            google_model: settings.google_model || '',
            gemini_model: settings.gemini_model || '',
            vertexai_model: settings.vertexai_model || '',
            vertexai_auth_mode: settings.vertexai_auth_mode,
            vertexai_region: settings.vertexai_region,
            vertexai_express_project_id: settings.vertexai_express_project_id,
            azure_base_url: settings.azure_base_url,
            azure_deployment_name: settings.azure_deployment_name,
            azure_api_version: settings.azure_api_version,
            azure_openai_model: settings.azure_openai_model,
            zai_endpoint: settings.zai_endpoint,
            siliconflow_endpoint: settings.siliconflow_endpoint,
            workers_ai_account_id: settings.workers_ai_account_id,
            show_external_models: settings.show_external_models,
            bypass_status_check: settings.bypass_status_check,
            ...(secretId ? { secret_id: secretId } : {}),
        };
    }

    buildConnectionConfigFromConnectionManagerProfile(profile = {}) {
        const rawSource = String(profile?.api || '').trim();
        const source = this.normalizeSourceName(rawSource) || rawSource;
        const model = String(profile?.model || '').trim();
        const endpoint = String(profile?.['api-url'] || '').trim();

        const connectionConfig = {
            chat_completion_source: source,
        };

        const modelKeys = this.getModelKeyCandidatesForSource(source);
        if (model) {
            if (modelKeys.length > 0) {
                for (const key of modelKeys) {
                    connectionConfig[key] = model;
                }
            } else {
                connectionConfig.model = model;
            }
        }

        if (source === 'custom' && endpoint) {
            connectionConfig.custom_url = endpoint;
            connectionConfig.reverse_proxy = endpoint;
        } else if (source === 'azure_openai' && endpoint) {
            connectionConfig.azure_base_url = endpoint;
        } else if (endpoint) {
            connectionConfig.reverse_proxy = endpoint;
        }

        if (profile?.['prompt-post-processing']) {
            connectionConfig.custom_prompt_post_processing = profile['prompt-post-processing'];
        }

        const secretId = String(profile?.['secret-id'] || '').trim();
        if (secretId) {
            connectionConfig.secret_id = secretId;
        }

        return connectionConfig;
    }

    normalizeConnectionManagerProfile(profile = {}) {
        const mode = String(profile?.mode || '').trim().toLowerCase();
        if (mode && mode !== 'cc') {
            return null;
        }

        const name = String(profile?.name || '').trim();
        const source = String(profile?.api || '').trim();
        const model = String(profile?.model || '').trim();

        if (!name || !source) {
            return null;
        }

        const connectionConfig = this.buildConnectionConfigFromConnectionManagerProfile(profile);
        const proxyPreset = String(profile?.proxy || '').trim();
        const preset = String(profile?.preset || '').trim();

        return {
            name,
            connectionConfig,
            proxyPreset,
            preset,
            model,
        };
    }

    async getConnectionManagerProfiles() {
        try {
            const { extension_settings } = await import('../../../../../../extensions.js');
            const rawProfiles = extension_settings?.connectionManager?.profiles;
            if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) {
                return [];
            }

            const normalizedProfiles = rawProfiles
                .map(profile => this.normalizeConnectionManagerProfile(profile))
                .filter(Boolean);

            normalizedProfiles.sort((left, right) => String(left.name).localeCompare(String(right.name)));
            return normalizedProfiles;
        } catch (error) {
            return [];
        }
    }

    async getSTConnectionProfiles() {
        try {
            return await this.getConnectionManagerProfiles();
        } catch (error) {
            console.error('[MemoryService] 讀取 API 連線檔失敗:', error);
            return [];
        }
    }

    async getSTConnectionProfileByName(profileName) {
        const target = String(profileName || '').trim();
        if (!target) return null;

        const profiles = await this.getSTConnectionProfiles();
        return profiles.find(profile => String(profile.name) === target) || null;
    }

    async applyProxyPresetToSettings(effectiveSettings, proxyPresetName) {
        const presetName = String(proxyPresetName || '').trim();
        if (!presetName) return;

        const normalized = presetName.toLowerCase();
        if (normalized === 'none' || normalized === '<none>') {
            effectiveSettings.reverse_proxy = '';
            effectiveSettings.proxy_password = '';
            return;
        }

        try {
            const { proxies } = await import('../../../../../../openai.js');
            const available = Array.isArray(proxies) ? proxies : [];
            const matched = available.find(item => String(item?.name || '').trim() === presetName);
            if (!matched) {
                return;
            }

            effectiveSettings.reverse_proxy = String(matched.url || '').trim();
            effectiveSettings.proxy_password = String(matched.password || '').trim();
        } catch {
            // Keep original connection fields if proxy presets are not available.
        }
    }

    async getResolvedApiRuntimeConfig(config = {}) {
        const {
            oai_settings,
            getChatCompletionModel,
            chat_completion_sources,
            openai_setting_names,
            openai_settings,
        } = await import('../../../../../../openai.js');
        const { main_api } = await import('../../../../../../../script.js');

        if (!main_api) {
            throw new Error(tSummary('apiNotConfigured'));
        }

        const selectedProfile = String(config?.stConnectionProfile || '').trim();
        const effectiveSettings = structuredClone(oai_settings);
        let profileModel = '';
        let profilePresetName = '';

        if (selectedProfile) {
            const profile = await this.getSTConnectionProfileByName(selectedProfile);
            if (!profile) {
                throw new Error(tSummary('apiProfileNotFound', { name: selectedProfile }));
            }

            Object.assign(effectiveSettings, profile.connectionConfig || {});
            await this.applyProxyPresetToSettings(effectiveSettings, profile.proxyPreset);
            profileModel = String(profile.model || '').trim();
            profilePresetName = String(profile.preset || '').trim();

            if (profilePresetName) {
                const presetSettings = this.findPresetSettingsByName(
                    profilePresetName,
                    openai_setting_names,
                    openai_settings,
                );

                if (presetSettings && typeof presetSettings === 'object') {
                    this.applySafePresetRuntimeSettings(effectiveSettings, presetSettings);
                }
            }
        }

        const runtimeSource = this.resolveRuntimeChatCompletionSource(
            effectiveSettings.chat_completion_source,
            chat_completion_sources,
        );
        if (runtimeSource) {
            effectiveSettings.chat_completion_source = runtimeSource;
        }

        const model = this.resolveModelForSettings(effectiveSettings, {
            getChatCompletionModel,
            fallbackProfileModel: profileModel,
        });

        if (!model) {
            throw new Error(tSummary('modelNotDetected'));
        }

        return {
            selectedProfile,
            presetName: profilePresetName,
            source: this.normalizeSourceName(effectiveSettings.chat_completion_source) || String(effectiveSettings.chat_completion_source || '').trim(),
            model,
            effectiveSettings,
            generation: this.extractGenerationControls(effectiveSettings),
        };
    }

    async callSTSharedAPI(prompt, config, maxTokens = null) {
        const runtime = await this.getResolvedApiRuntimeConfig(config);
        const generation = runtime.generation || {};
        const resolvedMaxTokens = this.toPositiveInteger(maxTokens, generation.maxResponseLength || 8192);

        console.info('[MemoryService] 準備發送總結請求', {
            source: runtime.source,
            model: runtime.model,
            profile: runtime.selectedProfile || '(current)',
            preset: runtime.presetName || '(none)',
            maxTokens: resolvedMaxTokens,
            promptLength: String(prompt || '').length,
        });

        const requestBody = {
            messages: this.buildSummaryMessages(prompt),
            model: runtime.model,
            max_tokens: resolvedMaxTokens,
            stream: false,
            ...this.extractStConnectionRequestFields(runtime.effectiveSettings),
            custom_prompt_post_processing: 'strict',
            include_reasoning: false,
            reasoning_effort: 'medium',
            enable_web_search: false,
            request_images: false,
        };

        if (Number.isFinite(generation.temperature)) {
            requestBody.temperature = generation.temperature;
        }

        if (Number.isFinite(generation.topP)) {
            requestBody.top_p = generation.topP;
        }

        if (Number.isFinite(generation.topK)) {
            requestBody.top_k = generation.topK;
        }

        if (Number.isFinite(generation.presencePenalty)) {
            requestBody.presence_penalty = generation.presencePenalty;
        }

        if (Number.isFinite(generation.frequencyPenalty)) {
            requestBody.frequency_penalty = generation.frequencyPenalty;
        }

        if (Number.isFinite(generation.topA)) {
            requestBody.top_a = generation.topA;
        }

        if (Number.isFinite(generation.minP)) {
            requestBody.min_p = generation.minP;
        }

        if (Number.isFinite(generation.repetitionPenalty)) {
            requestBody.repetition_penalty = generation.repetitionPenalty;
        }

        if (Number.isInteger(generation.contextLength)) {
            requestBody.openai_max_context = generation.contextLength;
        }

        if (Number.isInteger(generation.maxResponseLength)) {
            requestBody.openai_max_tokens = generation.maxResponseLength;
        }

        return this.requestViaStBackend(requestBody);
    }

    async requestViaStBackend(requestBody) {
        const headers = this.getRequestHeaders ? this.getRequestHeaders() : {};
        headers['Content-Type'] = 'application/json';

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

        try {
            const response = await fetch('/api/backends/chat-completions/generate', {
                method: 'POST',
                headers,
                body: JSON.stringify(requestBody),
                signal: controller.signal,
            });

            if (!response.ok) {
                const error = await response.text();
                throw new Error(tSummary('stApiError', { message: error }));
            }

            const data = await response.json();
            return data.choices?.[0]?.message?.content || '';
        } catch (error) {
            if (error.name === 'AbortError') {
                throw new Error(tSummary('apiTimeout', { seconds: REQUEST_TIMEOUT_MS / 1000 }));
            }
            throw error;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    /**
     * 創建世界書並添加總結條目
     */
    async createWorldBook(summaryText = '', floorRange = null, specifiedWorldBookName = null, entryOptions = {}) {
        try {
            const context = this.getContext ? this.getContext() : window.getContext?.();
            const metadataPersistBinding = this.getCurrentChatPersistBinding(context);

            const worldBookName = this.resolveWorldBookName(context, specifiedWorldBookName);
            let worldBookData = await this.getWorldBookData(worldBookName);
            const isNewWorldBook = !worldBookData;
            if (!worldBookData) {
                worldBookData = { entries: {} };
            }

            const options = this.normalizeWorldBookEntryOptions(entryOptions);
            const summary = String(summaryText || '').trim();
            if (summary) {
                this.appendSummaryEntry(worldBookName, worldBookData, summary, floorRange, options);
            }

            await saveWorldInfo(worldBookName, worldBookData, true);

            const shouldLinkToChat = !specifiedWorldBookName && !!options.linkToChat;
            let boundToChatLore = false;

            if (shouldLinkToChat && chat_metadata && this.canPersistChatMetadata(metadataPersistBinding, context)) {
                chat_metadata['world_info'] = worldBookName;
                if (saveMetadata) {
                    await saveMetadata();
                    boundToChatLore = true;
                }

                const $ = window.$;
                if ($) {
                    $('.chat_lorebook_button').addClass('world_set');
                }
            }

            await this.emitWorldInfoUpdated(worldBookName, worldBookData);

            this.eventBus?.emit('memory:worldbook-created', {
                name: worldBookName,
                data: worldBookData,
                boundToChatLore,
                newEntry: Boolean(summary),
                isNewWorldBook,
            });

            return {
                success: true,
                name: worldBookName,
                data: worldBookData,
                boundToChatLore,
                newEntry: Boolean(summary),
                isNewWorldBook,
            };
        } catch (error) {
            console.error('[MemoryService] 創建世界書失敗:', error);
            throw error;
        }
    }

    getJsonHeaders() {
        return {
            ...(this.getRequestHeaders ? this.getRequestHeaders() : {}),
            'Content-Type': 'application/json',
        };
    }

    async getWorldBookData(name) {
        try {
            const response = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers: this.getJsonHeaders(),
                body: JSON.stringify({ name }),
            });

            if (!response.ok) {
                return null;
            }

            return await response.json();
        } catch (error) {
            return null;
        }
    }

    resolveWorldBookName(context, specifiedWorldBookName) {
        if (specifiedWorldBookName) {
            return specifiedWorldBookName;
        }

        const fromContext = context?.chat_metadata?.['world_info'];
        if (fromContext) {
            return fromContext;
        }

        const fromMetadata = chat_metadata?.['world_info'];
        if (fromMetadata) {
            return fromMetadata;
        }

        return this.generateAutoWorldBookName(context);
    }

    generateAutoWorldBookName(context) {
        const characterName = context?.name2 || context?.name || 'Unknown';
        const chatId = context?.chatId || '';

        const match = String(chatId).match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*@?\s*(\d{1,2})h\s*(\d{1,2})m/);
        if (!match) {
            return `${characterName} - 記憶`;
        }

        const [, yearFull, month, day, hour, minute] = match;
        const stamp = `${yearFull.slice(2)}${month.padStart(2, '0')}${day.padStart(2, '0')} ${hour.padStart(2, '0')}${minute.padStart(2, '0')}`;
        return `${characterName} - 記憶 ${stamp}`;
    }

    appendSummaryEntry(worldBookName, worldBookData, summaryText, floorRange, entryOptions = {}) {
        const newEntry = createWorldInfoEntry(worldBookName, worldBookData);
        if (!newEntry) {
            throw new Error(tSummary('createWorldbookEntryFailed'));
        }

        const existingEntries = Object.values(worldBookData.entries || {});
        const maxOrder = existingEntries.reduce((max, entry) => Math.max(max, entry.order || 0), 0);
        const entryName = this.getSummaryEntryName(existingEntries, floorRange);
        const options = this.normalizeWorldBookEntryOptions(entryOptions);
        const state = this.resolveWorldBookEntryState(options.entryState);
        const insertion = this.resolveWorldBookInsertionConfig(options.insertionPosition, options.insertionRole);
        const insertionDepth = this.resolveWorldBookInsertionDepth(options.insertionDepth);
        const primaryKeywords = this.resolvePrimaryKeywords(options.primaryKeyword, entryName);

        newEntry.comment = entryName;
        newEntry.content = summaryText;
        newEntry.key = options.createPrimaryKeyword ? primaryKeywords : [];
        newEntry.addMemo = true;
        newEntry.constant = state.constant;
        newEntry.vectorized = state.vectorized;
        newEntry.selective = true;
        newEntry.order = maxOrder + 1;
        newEntry.position = insertion.position;
        newEntry.role = insertion.position === WORLD_INFO_POSITION.atDepth ? insertion.role : null;
        newEntry.excludeRecursion = !!options.excludeRecursion;
        newEntry.preventRecursion = !!options.preventRecursion;
        if (insertion.position === WORLD_INFO_POSITION.atDepth) {
            newEntry.depth = insertionDepth;
        }
        if (newEntry.extensions && typeof newEntry.extensions === 'object' && !Array.isArray(newEntry.extensions)) {
            newEntry.extensions.position = insertion.position;
            newEntry.extensions.role = insertion.position === WORLD_INFO_POSITION.atDepth ? insertion.role : null;
            newEntry.extensions.exclude_recursion = !!options.excludeRecursion;
            newEntry.extensions.prevent_recursion = !!options.preventRecursion;
        }
        newEntry.probability = 100;
        newEntry.useProbability = true;
    }

    normalizeWorldBookEntryOptions(options = {}) {
        return {
            createPrimaryKeyword: !!options?.createPrimaryKeyword,
            primaryKeyword: String(options?.primaryKeyword || '').trim(),
            entryState: String(options?.entryState || 'always'),
            linkToChat: !!options?.linkToChat,
            insertionPosition: Number.parseInt(options?.insertionPosition, 10),
            insertionRole: Number.parseInt(options?.insertionRole, 10),
            insertionDepth: Number.parseInt(options?.insertionDepth, 10),
            excludeRecursion: !!options?.excludeRecursion,
            preventRecursion: !!options?.preventRecursion,
        };
    }

    resolveWorldBookInsertionConfig(position, role) {
        const validPositions = new Set(Object.values(WORLD_INFO_POSITION));
        const parsedPosition = Number.parseInt(position, 10);
        const resolvedPosition = validPositions.has(parsedPosition)
            ? parsedPosition
            : WORLD_INFO_POSITION.after;

        const validRoles = new Set(Object.values(EXTENSION_PROMPT_ROLE));
        const parsedRole = Number.parseInt(role, 10);
        const resolvedRole = validRoles.has(parsedRole)
            ? parsedRole
            : EXTENSION_PROMPT_ROLE.SYSTEM;

        if (resolvedPosition !== WORLD_INFO_POSITION.atDepth) {
            return {
                position: resolvedPosition,
                role: null,
            };
        }

        return {
            position: resolvedPosition,
            role: resolvedRole,
        };
    }

    resolveWorldBookInsertionDepth(depth) {
        const parsedDepth = Number.parseInt(depth, 10);
        if (!Number.isFinite(parsedDepth)) {
            return DEFAULT_WORLD_INFO_DEPTH;
        }

        return Math.min(Math.max(parsedDepth, 0), MAX_WORLD_INFO_DEPTH);
    }

    resolvePrimaryKeywords(customKeyword, fallbackKeyword) {
        const value = String(customKeyword || '').trim();
        if (!value) {
            return [fallbackKeyword];
        }

        const parsed = value.replace(/{{\s*entry_name\s*}}/gi, fallbackKeyword);
        const parts = parsed
            .split(/[，,]/)
            .map(item => item.trim())
            .filter(Boolean);

        if (parts.length === 0) {
            return [fallbackKeyword];
        }

        return [...new Set(parts)];
    }

    resolveWorldBookEntryState(entryState) {
        switch (String(entryState || '').toLowerCase()) {
            case 'keyword':
                return {
                    constant: false,
                    vectorized: false,
                };
            case 'embedding':
                return {
                    constant: false,
                    vectorized: true,
                };
            case 'always':
            default:
                return {
                    constant: true,
                    vectorized: false,
                };
        }
    }

    getSummaryEntryName(existingEntries, floorRange) {
        if (floorRange && Number.isInteger(floorRange.start) && Number.isInteger(floorRange.end)) {
            const from = floorRange.start;
            const to = floorRange.end;
            return from === to ? `#${from}` : `#${from}-${to}`;
        }

        const summaryIndices = existingEntries
            .map(entry => String(entry?.comment || '').trim())
            .map(comment => {
                const match = comment.match(/^總結\s*(\d+)$/);
                return match ? Number.parseInt(match[1], 10) : null;
            })
            .filter(value => Number.isInteger(value));

        const nextIndex = summaryIndices.length > 0
            ? (Math.max(...summaryIndices) + 1)
            : 0;

        return `總結${nextIndex}`;
    }

    async emitWorldInfoUpdated(name, data) {
        const source = window.eventSource || this.dependencies?.eventSource;
        const types = window.event_types || this.dependencies?.event_types;
        if (source && types) {
            await source.emit(types.WORLDINFO_UPDATED, name, data);
        }
    }
}

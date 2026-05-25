import { getCurrentLocale } from '../../../../../../i18n.js';

const SUPPORTED_LOCALES = ['zh-tw', 'zh-cn', 'en', 'ja'];

const TEXTS = {
    'zh-tw': {
        macrosTitle: '可用巨集',
        macroChatMessages: '{{chat_messages}}：手動總結或自動總結選定範圍的聊天內容',
        macroPersona: '{{persona}}：使用者 persona / 使用者資訊',
        macroDescription: '{{description}}：角色卡主要欄位',
        macroWorldbook: '{{worldbook}}：勾選的世界書條目內容',
        macroSummaries: '{{summaries}}：勾選的過往總結內容',
        macroLength: '{{length}}：總結字數提示',
        macroLanguage: '{{language}}：摘要輸出語言（英文值）',
        macroIfHint: '可使用 if 變數',
        summaryLanguageLabel: '摘要語言',
        summaryLanguageHint: '會填入 {{language}} 巨集',
        tokenCountLabel: '符元',
        summaryHistoryCountLabel: '過往總結',
        summaryHistoryCheckedLabel: '已勾選',
        noAdjustableMessages: '當前聊天沒有可調整的訊息',
        noDisplayableMessages: '當前聊天沒有可顯示的訊息',
        invalidRange: '訊息範圍無效：起始訊息不能大於結束訊息',
        rangeActionHide: '隱藏',
        rangeActionShow: '顯示',
        rangeActionSuccess: '已{action} #{start} 到 #{end} 的訊息',
        popupFrom: '從#',
        popupTo: '到#',
        popupApply: '套用範圍',
        popupReset: '重設',
        popupViewHidden: '查看隱藏',
        popupViewAll: '查看全部',
        popupSummaryAll: '範圍 #{start} 到 #{end}，顯示 {count} 則訊息',
        popupSummaryHidden: '範圍 #{start} 到 #{end}，共 {total} 則訊息，隱藏訊息 {hidden} 則',
        popupNoHidden: '此訊息範圍內沒有隱藏訊息',
        popupNoMessages: '此訊息範圍內沒有訊息',
        popupRoleHidden: '隱藏訊息',
        popupRoleUser: '使用者',
        popupRoleAi: 'AI',
        popupEmptyContent: '(空內容)',
        popupTruncatedSuffix: '...(已截斷)',
        summaryStart: '開始總結訊息 #{start} 至 #{end} 的內容...',
        summaryDone: '已總結訊息 #{start} 至 #{end} 的內容',
        autoSummaryDone: '自動總結完成：訊息 #{start} 至 #{end}',
        unmarkedMessageRange: '未標註訊息範圍',
    },
    'zh-cn': {
        macrosTitle: '可用宏',
        macroChatMessages: '{{chat_messages}}：手动总结或自动总结选定范围的聊天内容',
        macroPersona: '{{persona}}：用户 persona / 用户信息',
        macroDescription: '{{description}}：角色卡主要字段',
        macroWorldbook: '{{worldbook}}：勾选的世界书条目内容',
        macroSummaries: '{{summaries}}：勾选的过往总结内容',
        macroLength: '{{length}}：总结字数提示',
        macroLanguage: '{{language}}：摘要输出语言（英文值）',
        macroIfHint: '可使用 if 变量',
        summaryLanguageLabel: '摘要语言',
        summaryLanguageHint: '会填入 {{language}} 宏',
        tokenCountLabel: '符元',
        summaryHistoryCountLabel: '过往总结',
        summaryHistoryCheckedLabel: '已勾选',
        noAdjustableMessages: '当前聊天没有可调整的消息',
        noDisplayableMessages: '当前聊天没有可显示的消息',
        invalidRange: '消息范围无效：起始消息不能大于结束消息',
        rangeActionHide: '隐藏',
        rangeActionShow: '显示',
        rangeActionSuccess: '已{action} #{start} 到 #{end} 的消息',
        popupFrom: '从#',
        popupTo: '到#',
        popupApply: '应用范围',
        popupReset: '重置',
        popupViewHidden: '查看隐藏',
        popupViewAll: '查看全部',
        popupSummaryAll: '范围 #{start} 到 #{end}，显示 {count} 条消息',
        popupSummaryHidden: '范围 #{start} 到 #{end}，共 {total} 条消息，隐藏消息 {hidden} 条',
        popupNoHidden: '此消息范围内没有隐藏消息',
        popupNoMessages: '此消息范围内没有消息',
        popupRoleHidden: '隐藏消息',
        popupRoleUser: '用户',
        popupRoleAi: 'AI',
        popupEmptyContent: '(空内容)',
        popupTruncatedSuffix: '...(已截断)',
        summaryStart: '开始总结消息 #{start} 至 #{end} 的内容...',
        summaryDone: '已总结消息 #{start} 至 #{end} 的内容',
        autoSummaryDone: '自动总结完成：消息 #{start} 至 #{end}',
        unmarkedMessageRange: '未标注消息范围',
    },
    en: {
        macrosTitle: 'Available Macros',
        macroChatMessages: '{{chat_messages}}: Selected chat content for manual or automatic summarization',
        macroPersona: '{{persona}}: User persona / user profile',
        macroDescription: '{{description}}: Main character card fields',
        macroWorldbook: '{{worldbook}}: Selected world book entries',
        macroSummaries: '{{summaries}}: Selected previous summaries',
        macroLength: '{{length}}: Summary length hint',
        macroLanguage: '{{language}}: Output summary language (English value)',
        macroIfHint: 'You can use if variables',
        summaryLanguageLabel: 'Summary Language',
        summaryLanguageHint: 'Injected into {{language}} macro',
        tokenCountLabel: 'Tokens',
        summaryHistoryCountLabel: 'Summaries',
        summaryHistoryCheckedLabel: 'Selected',
        noAdjustableMessages: 'No messages are available to adjust in the current chat',
        noDisplayableMessages: 'No messages are available to display in the current chat',
        invalidRange: 'Invalid message range: start message cannot be greater than end message',
        rangeActionHide: 'hidden',
        rangeActionShow: 'shown',
        rangeActionSuccess: 'Messages #{start} to #{end} have been {action}',
        popupFrom: 'From #',
        popupTo: 'To #',
        popupApply: 'Apply Range',
        popupReset: 'Reset',
        popupViewHidden: 'View Hidden',
        popupViewAll: 'View All',
        popupSummaryAll: 'Range #{start} to #{end}, showing {count} messages',
        popupSummaryHidden: 'Range #{start} to #{end}, total {total} messages, hidden {hidden}',
        popupNoHidden: 'No hidden messages in this message range',
        popupNoMessages: 'No messages in this message range',
        popupRoleHidden: 'Hidden',
        popupRoleUser: 'User',
        popupRoleAi: 'AI',
        popupEmptyContent: '(empty)',
        popupTruncatedSuffix: '...(truncated)',
        summaryStart: 'Starting summarization for messages #{start} to #{end}...',
        summaryDone: 'Summarized messages #{start} to #{end}',
        autoSummaryDone: 'Auto summary completed: messages #{start} to #{end}',
        unmarkedMessageRange: 'Unmarked message range',
    },
    ja: {
        macrosTitle: '利用可能なマクロ',
        macroChatMessages: '{{chat_messages}}: 手動要約または自動要約で選択されたチャット内容',
        macroPersona: '{{persona}}: ユーザー persona / ユーザー情報',
        macroDescription: '{{description}}: キャラクターカードの主要項目',
        macroWorldbook: '{{worldbook}}: 選択したワールドブック項目内容',
        macroSummaries: '{{summaries}}: 選択した過去要約内容',
        macroLength: '{{length}}: 要約文字数のヒント',
        macroLanguage: '{{language}}: 要約出力言語（英語値）',
        macroIfHint: 'if 変数が使えます',
        summaryLanguageLabel: '要約言語',
        summaryLanguageHint: '{{language}} マクロに挿入されます',
        tokenCountLabel: 'トークン',
        summaryHistoryCountLabel: '要約履歴',
        summaryHistoryCheckedLabel: '選択済み',
        noAdjustableMessages: '現在のチャットに調整可能なメッセージはありません',
        noDisplayableMessages: '現在のチャットに表示できるメッセージはありません',
        invalidRange: 'メッセージ範囲が無効です: 開始番号は終了番号より大きくできません',
        rangeActionHide: '非表示',
        rangeActionShow: '表示',
        rangeActionSuccess: '#{start} から #{end} のメッセージを{action}しました',
        popupFrom: '開始 #',
        popupTo: '終了 #',
        popupApply: '範囲を適用',
        popupReset: 'リセット',
        popupViewHidden: '非表示のみ表示',
        popupViewAll: 'すべて表示',
        popupSummaryAll: '範囲 #{start} から #{end}、{count} 件を表示',
        popupSummaryHidden: '範囲 #{start} から #{end}、合計 {total} 件、非表示 {hidden} 件',
        popupNoHidden: 'このメッセージ範囲に非表示メッセージはありません',
        popupNoMessages: 'このメッセージ範囲にメッセージはありません',
        popupRoleHidden: '非表示',
        popupRoleUser: 'ユーザー',
        popupRoleAi: 'AI',
        popupEmptyContent: '(空)',
        popupTruncatedSuffix: '...(省略)',
        summaryStart: 'メッセージ #{start} から #{end} の要約を開始します...',
        summaryDone: 'メッセージ #{start} から #{end} を要約しました',
        autoSummaryDone: '自動要約完了: メッセージ #{start} から #{end}',
        unmarkedMessageRange: 'メッセージ範囲未設定',
    },
};

const SUMMARY_LANGUAGE_LABELS = {
    'zh-tw': {
        'Traditional Chinese': '繁體中文',
        'Simplified Chinese': '簡體中文',
        English: '英文',
        Japanese: '日文',
    },
    'zh-cn': {
        'Traditional Chinese': '繁体中文',
        'Simplified Chinese': '简体中文',
        English: '英文',
        Japanese: '日文',
    },
    en: {
        'Traditional Chinese': 'Traditional Chinese',
        'Simplified Chinese': 'Simplified Chinese',
        English: 'English',
        Japanese: 'Japanese',
    },
    ja: {
        'Traditional Chinese': '繁体字中国語',
        'Simplified Chinese': '簡体字中国語',
        English: '英語',
        Japanese: '日本語',
    },
};

function normalizeLocale(localeValue) {
    const locale = String(localeValue || '').trim().toLowerCase();

    if (!locale) {
        return 'en';
    }

    if (locale.startsWith('zh-tw') || locale.startsWith('zh-hk') || locale.startsWith('zh-mo')) {
        return 'zh-tw';
    }

    if (locale.startsWith('zh')) {
        return 'zh-cn';
    }

    if (locale.startsWith('ja')) {
        return 'ja';
    }

    return 'en';
}

export function getSummaryUiLocale() {
    let locale = '';

    try {
        locale = typeof getCurrentLocale === 'function' ? getCurrentLocale() : '';
    } catch {
        locale = '';
    }

    if (!locale && typeof navigator !== 'undefined') {
        locale = navigator.language || navigator.userLanguage || '';
    }

    const normalized = normalizeLocale(locale);
    return SUPPORTED_LOCALES.includes(normalized) ? normalized : 'en';
}

export function tSummary(key, params = {}) {
    const locale = getSummaryUiLocale();
    const table = TEXTS[locale] || TEXTS.en;
    const fallbackTable = TEXTS.en;
    const template = table?.[key] ?? fallbackTable?.[key] ?? String(key || '');

    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token) => {
        if (!Object.prototype.hasOwnProperty.call(params, token)) {
            return match;
        }

        const value = params[token];
        return value === undefined || value === null ? '' : String(value);
    });
}

export function getSummaryLanguageOptions() {
    const locale = getSummaryUiLocale();
    const labels = SUMMARY_LANGUAGE_LABELS[locale] || SUMMARY_LANGUAGE_LABELS.en;

    return [
        {
            value: 'Traditional Chinese',
            label: labels['Traditional Chinese'] || 'Traditional Chinese',
        },
        {
            value: 'Simplified Chinese',
            label: labels['Simplified Chinese'] || 'Simplified Chinese',
        },
        {
            value: 'English',
            label: labels.English || 'English',
        },
        {
            value: 'Japanese',
            label: labels.Japanese || 'Japanese',
        },
    ];
}

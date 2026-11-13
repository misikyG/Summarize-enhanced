import { tSummary } from '../ui/i18n/summaryI18n.js';

export function shouldSkipContent(text, blacklist) {
    if (!blacklist || blacklist.length === 0) return false;

    const lowerText = String(text || '').toLowerCase();
    return blacklist.some(keyword => {
        const lowerKeyword = keyword.trim().toLowerCase();
        return lowerKeyword && lowerText.includes(lowerKeyword);
    });
}

export function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MESSAGE_EXCLUSION_LIST_PREFIX_REGEX = /^(?:[-*+]\s+|\d+[.)]\s+)/;

function stripWrappedPatternQuotes(pattern) {
    const input = String(pattern || '').trim();
    if (!input) {
        return '';
    }

    const quoteMatch = input.match(/^(["'])([\s\S]*)\1$/);
    if (quoteMatch) {
        return quoteMatch[2].trim();
    }

    if (input.startsWith('`') && input.endsWith('`') && !input.startsWith('```')) {
        return input.slice(1, -1).trim();
    }

    return input;
}

function normalizeMessageExclusionPattern(pattern) {
    let normalizedPattern = String(pattern || '')
        .replace(/\u00a0/g, ' ')
        .trim();

    if (!normalizedPattern) {
        return '';
    }

    normalizedPattern = normalizedPattern.replace(MESSAGE_EXCLUSION_LIST_PREFIX_REGEX, '').trim();
    normalizedPattern = stripWrappedPatternQuotes(normalizedPattern);
    return normalizedPattern.trim();
}

function splitMessageExclusionPatterns(pattern) {
    const normalizedInput = String(pattern ?? '')
        .replace(/\r\n?/g, '\n')
        .trim();

    if (!normalizedInput) {
        return [];
    }

    if (!normalizedInput.includes('\n')) {
        const singlePattern = normalizeMessageExclusionPattern(normalizedInput);
        return singlePattern ? [singlePattern] : [];
    }

    const lines = normalizedInput.split('\n')
        .map(line => String(line || '').trim())
        .filter(Boolean);
    const hasListPrefix = lines.some(line => MESSAGE_EXCLUSION_LIST_PREFIX_REGEX.test(line));

    if (!hasListPrefix) {
        const singlePattern = normalizeMessageExclusionPattern(normalizedInput);
        return singlePattern ? [singlePattern] : [];
    }

    const uniquePatterns = [];
    for (const line of lines) {
        const normalizedLine = normalizeMessageExclusionPattern(line);
        if (!normalizedLine || uniquePatterns.includes(normalizedLine)) {
            continue;
        }
        uniquePatterns.push(normalizedLine);
    }

    return uniquePatterns;
}

function normalizeRegexRuleFlags(flags = '') {
    const cleanedFlags = String(flags || '').replace(/[^gimsuy]/g, '');
    const uniqueFlags = [...new Set(cleanedFlags.split(''))].join('');
    return uniqueFlags.includes('g') ? uniqueFlags : `${uniqueFlags}g`;
}

export function buildRegexFromRulePattern(pattern) {
    const normalizedPattern = normalizeMessageExclusionPattern(pattern);
    if (!normalizedPattern) {
        throw new Error(tSummary('exclusionEmptyRegex'));
    }

    const literalMatch = normalizedPattern.match(/^\/([\s\S]*)\/([a-z]*)$/i);
    if (literalMatch) {
        const source = literalMatch[1];
        const flags = normalizeRegexRuleFlags(literalMatch[2]);
        return new RegExp(source, flags);
    }

    return new RegExp(normalizedPattern, 'g');
}

export function applyRegexExclusionRules(text, rules = []) {
    let output = String(text || '');
    if (!Array.isArray(rules) || rules.length === 0 || !output) {
        return output;
    }

    for (const rule of rules) {
        if (rule?.enabled === false) {
            continue;
        }

        const patternInput = String(rule?.pattern || '').trim();
        if (!patternInput) {
            continue;
        }

        const patterns = splitMessageExclusionPatterns(patternInput);
        if (patterns.length === 0) {
            continue;
        }

        for (const pattern of patterns) {
            try {
                const regex = buildRegexFromRulePattern(pattern);
                output = output.replace(regex, '');
            } catch (error) {
                console.warn('[contentFilter] Ignore invalid regex exclusion rule:', pattern, error);
            }
        }
    }

    return output
        .replace(/\n\s*\n\s*\n/g, '\n\n')
        .trim();
}



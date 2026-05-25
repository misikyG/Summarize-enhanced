import { escapeRegex, shouldSkipContent } from './contentFilter.js';

/**
 * 根據規則提取可用文本，供總結流程使用。
 */
export function extractTagContent(text, rules = [], blacklist = []) {
  const sourceText = String(text || '');
  if (rules.length === 0) {
    return sourceText;
    }

    const blockExcludeRules = rules.filter(rule => rule.type === 'exclude' && rule.enabled);
    const includeRules = rules.filter(rule => (rule.type === 'include' || rule.type === 'regex_include') && rule.enabled);
    const cleanupRules = rules.filter(rule => rule.type === 'regex_exclude' && rule.enabled);

  let workingText = sourceText;

    for (const rule of blockExcludeRules) {
        try {
            const tagRegex = new RegExp(`<${escapeRegex(rule.value)}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${escapeRegex(rule.value)}>`, 'gi');
            workingText = workingText.replace(tagRegex, '');
        } catch (error) {
      console.error('[tagExtractor] Block exclusion rule failed:', rule, error);
        }
    }

  const extractedContents = [];
    if (includeRules.length > 0) {
        for (const rule of includeRules) {
      const results = [];
            try {
                if (rule.type === 'include') {
                    results.push(...extractSimpleTag(workingText, rule.value));
                    results.push(...extractCurlyBraceTag(workingText, rule.value));
                } else if (rule.type === 'regex_include') {
                    const regex = new RegExp(rule.value, 'gi');
                    const matches = [...workingText.matchAll(regex)];
                    matches.forEach(match => {
                        if (match[1]) results.push(match[1]);
                    });
                }
            } catch (error) {
        console.error('[tagExtractor] Inclusion rule failed:', rule, error);
            }

      results.forEach(content => {
        const trimmed = String(content || '').trim();
        if (trimmed) {
          extractedContents.push(trimmed);
        }
      });
        }
    } else {
        extractedContents.push(workingText);
    }

  const finalContents = [];
    for (let contentBlock of extractedContents) {
        for (const rule of cleanupRules) {
            try {
                const regex = new RegExp(rule.value, 'gi');
                contentBlock = contentBlock.replace(regex, '');
            } catch (error) {
        console.error('[tagExtractor] Cleanup rule failed:', rule, error);
            }
        }

        if (!shouldSkipContent(contentBlock, blacklist)) {
            finalContents.push(contentBlock);
        }
    }

    const joinedContent = finalContents.join('\n\n');
    return joinedContent
        .replace(/\n\s*\n\s*\n/g, '\n\n')
        .replace(/^\s+|\s+$/g, '')
        .trim();
}

function extractSimpleTag(text, tag) {
  const extractedContent = [];
  const regex = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const matches = [...text.matchAll(regex)];

  matches.forEach(match => {
    if (match[1]) {
      extractedContent.push(match[1].trim());
    }
  });

  // 检查是否有未闭合的标签
  const openTags = (text.match(new RegExp(`<${tag}>`, 'gi')) || []).length;
  const closeTags = (text.match(new RegExp(`<\\/${tag}>`, 'gi')) || []).length;

  if (openTags > closeTags) {
    console.warn(`警告: 发现 ${openTags - closeTags} 个未闭合的 <${tag}> 标签`);
  }

  return extractedContent;
}

function extractCurlyBraceTag(text, tag) {
  const extractedContent = [];
  const escapedTag = escapeRegex(tag);

  // Find all starting positions of the target tag
  const startPattern = new RegExp(`\\{${escapedTag}\\|`, 'gi');
  let match;

  while ((match = startPattern.exec(text)) !== null) {
    const startPos = match.index;
    const contentStart = startPos + match[0].length;

    // Find the matching closing brace, accounting for nested braces
    let braceCount = 1;
    let pos = contentStart;

    while (pos < text.length && braceCount > 0) {
      if (text[pos] === '{') {
        braceCount++;
      } else if (text[pos] === '}') {
        braceCount--;
      }
      pos++;
    }

    if (braceCount === 0) {
      // Found the matching closing brace
      const content = text.substring(contentStart, pos - 1);
      if (content.trim()) {
        extractedContent.push(content.trim());
      }
    }

    // Continue searching from after this match
    startPattern.lastIndex = startPos + 1;
  }

  return extractedContent;
}

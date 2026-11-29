import { describe, expect, it } from 'vitest';
import { contentCoveredBy } from './patterns';
import { DEFAULT_STORAGE_RULES } from './storage';

describe('contentCoveredBy', () => {
    it('names the content a broad pattern takes in', () => {
        expect(contentCoveredBy('wp-content/')).toBe('the media library (wp-content/uploads)');
        expect(contentCoveredBy('wp-content/uploads/')).toBe(
            'the media library (wp-content/uploads)',
        );
        expect(contentCoveredBy('wp-content/plugins/')).toBe('the plugins');
        expect(contentCoveredBy('*.php')).toBe('the plugins');
        expect(contentCoveredBy('*')).toBe('the media library (wp-content/uploads)');
        expect(contentCoveredBy('wp-config.php')).toBe('wp-config.php');
        expect(contentCoveredBy('modules/')).toBe('the PrestaShop modules');
    });

    it('stays quiet for what a site rebuilds, and for every default rule', () => {
        for (const pattern of [
            'wp-content/cache/',
            'wp-content/uploads/wc-logs/',
            'error_log',
            '',
        ]) {
            expect(contentCoveredBy(pattern), pattern).toBeNull();
        }
        for (const rule of DEFAULT_STORAGE_RULES) {
            expect(contentCoveredBy(rule.pattern), rule.pattern).toBeNull();
        }
    });
});

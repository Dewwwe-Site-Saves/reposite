import { describe, expect, it } from 'vitest';
import { compileRuleActions, contentCoveredBy, fromWebRoot, patternsForFile } from './patterns';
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

describe('compileRuleActions', () => {
    const actionFor = compileRuleActions([
        { pattern: 'wp-content/uploads/videos/', action: 'localOnly' },
        { pattern: '*.zip', action: 'exclude' },
        { pattern: 'wp-content/cache/', action: 'exclude' },
        { pattern: 'wp-content/uploads/big.mp4', action: 'localOnly' },
    ]);

    it('names the action of the rule that takes the file in', () => {
        expect(actionFor('wp-content/uploads/big.mp4')).toBe('localOnly');
        expect(actionFor('wp-content/plugins/plugin/archive.zip')).toBe('exclude');
    });

    it('follows a folder rule down to its files', () => {
        expect(actionFor('wp-content/cache/page/index.html')).toBe('exclude');
        expect(actionFor('wp-content/uploads/videos/2026/clip.mp4')).toBe('localOnly');
    });

    it('lets exclude win when both actions reach the file', () => {
        expect(actionFor('wp-content/uploads/videos/pack.zip')).toBe('exclude');
    });

    it('answers null for a file no rule reaches', () => {
        expect(actionFor('wp-content/uploads/2026/photo.jpg')).toBeNull();
        expect(actionFor('wp-content/uploads/videos')).toBeNull();
        expect(compileRuleActions([])('index.php')).toBeNull();
    });
});

describe('patternsForFile', () => {
    it('offers the file and its folder', () => {
        expect(patternsForFile('wp-content/uploads/videos/hero.mp4')).toEqual({
            file: 'wp-content/uploads/videos/hero.mp4',
            fileAnyDepth: false,
            folder: 'wp-content/uploads/videos/',
        });
    });

    it('has no folder for a file at the web root, whose name then matches anywhere', () => {
        expect(patternsForFile('backup.zip')).toEqual({
            file: 'backup.zip',
            fileAnyDepth: true,
            folder: null,
        });
    });
});

describe('fromWebRoot', () => {
    it('strips the web root of the site, and leaves the dump out', () => {
        expect(fromWebRoot('www/wp-content/a.zip', 'www')).toBe('wp-content/a.zip');
        expect(fromWebRoot('domains/x/public_html/a.zip', 'domains/x/public_html')).toBe('a.zip');
        expect(fromWebRoot('db.sql', 'www')).toBeNull();
        expect(fromWebRoot('wp-content/a.zip', '')).toBe('wp-content/a.zip');
        expect(fromWebRoot('db.sql', '')).toBeNull();
    });
});

import fs from 'node:fs';

const html = fs.readFileSync(
    new URL('../src/plugins/memory-index/memory-index.html', import.meta.url),
    'utf8'
);

describe('memory-index management page', () => {
    test('includes a no-write trigger evaluator', () => {
        expect(html).toContain('id="evaluatorText"');
        expect(html).toContain('id="evaluateBtn"');
        expect(html).toContain('id="evaluationResult"');
        expect(html).toContain("api('/api/memory-index/evaluate'");
        expect(html).toContain('function formatDecision');
    });

    test('includes decision metadata filters and superseded status', () => {
        expect(html).toContain('id="category"');
        expect(html).toContain('id="triggerSource"');
        expect(html).toContain('id="indexStatus"');
        expect(html).toContain('<option value="superseded">superseded</option>');
        expect(html).toContain("params.set('category', category)");
        expect(html).toContain("params.set('triggerSource', triggerSource)");
        expect(html).toContain("params.set('indexStatus', indexStatus)");
    });

    test('renders confidence, margin, and index status from metadata', () => {
        expect(html).toContain('metadata.finalScore');
        expect(html).toContain('metadata.margin');
        expect(html).toContain('metadata.indexStatus');
    });
});

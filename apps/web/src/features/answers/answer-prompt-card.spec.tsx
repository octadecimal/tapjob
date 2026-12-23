import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AnswerPromptCard } from './answer-prompt-card';

describe('AnswerPromptCard dashboard seam', () => {
  it('renders visible question label, automatic-saving explanation, and Don’t save opt-out control', () => {
    const html = renderToStaticMarkup(
      <AnswerPromptCard
        question="Can you lift 50 pounds repeatedly?"
        meaningKey="lifting_50_lbs"
        jobTitle="Warehouse Associate"
        employer="Kettle River Beverage"
      />,
    );

    expect(html).toContain('Answer here');
    expect(html).toContain('Warehouse Associate');
    expect(html).toContain('Kettle River Beverage');
    expect(html).toContain('Can you lift 50 pounds repeatedly?');
    expect(html).toContain('Don’t save this answer');
    expect(html).toContain('Otherwise it’s kept in Saved Answers so you aren’t asked again.');
    expect(html).toContain('Save answer');
  });
});

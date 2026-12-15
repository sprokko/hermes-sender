// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JiraFieldCombobox, searchJiraFields } from '../../src/web/components/JiraFieldCombobox';

const fields = [
  { id: 'customfield_10', name: 'Global email' },
  { id: 'customfield_20', name: 'Project email', projectAvailable: true },
  { id: 'customfield_30', name: 'Another project field', projectAvailable: false },
];
afterEach(cleanup);
function Box({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <><label htmlFor="map">Email</label><JiraFieldCombobox id="map" value={value} fields={fields} onChange={setValue} /><output>{value}</output><button>Outside</button></>;
}
describe('Jira searchable mapping', () => {
  it('searches names and IDs across hundreds of fields, prioritizing project fields', () => {
    const many = [...fields, ...Array.from({ length: 600 }, (_, i) => ({ id: `customfield_${1000 + i}`, name: `Other ${i}` }))];
    expect(searchJiraFields(many, 'EMAIL').map((f) => f.id)).toEqual(['customfield_20', 'customfield_10']);
    expect(searchJiraFields(many, 'customfield_1599')).toHaveLength(1);
    expect(searchJiraFields(many, 'not found')).toEqual([]);
  });
  it('opens a traditional menu, filters on typing and selects with the keyboard', () => {
    render(<Box />);
    fireEvent.click(screen.getByRole('button', { name: 'Apri elenco map' }));
    expect(screen.getAllByRole('option')[0]!.textContent).toContain('Project email');
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'customfield_10' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((input as HTMLInputElement).value).toBe('Global email (customfield_10)');
    expect(screen.queryByRole('listbox')).toBeNull();
  });
  it('supports arrows, Home/End, Escape and restores the saved selection', () => {
    render(<Box initial="customfield_10" />);
    const input = screen.getByRole('combobox');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'End' });
    expect(input.getAttribute('aria-activedescendant')).toMatch(/-2$/);
    fireEvent.keyDown(input, { key: 'Home' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect((input as HTMLInputElement).value).toBe('Project email (customfield_20)');
    fireEvent.change(input, { target: { value: 'absent' } });
    expect(screen.getByText('Nessun campo trovato')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect((input as HTMLInputElement).value).toBe('Project email (customfield_20)');
  });
  it('clears or changes selections and keeps an unavailable saved ID visible', () => {
    render(<Box initial="customfield_999" />);
    const input = screen.getByRole('combobox');
    expect((input as HTMLInputElement).value).toBe('customfield_999');
    fireEvent.click(screen.getByRole('button', { name: 'Cancella selezione map' }));
    expect((input as HTMLInputElement).value).toBe('');
    fireEvent.click(input);
    fireEvent.click(screen.getByRole('option', { name: /Project email/ }));
    expect((input as HTMLInputElement).value).toContain('customfield_20');
  });
  it('does not save search input, and closing with Tab keeps the original mapping', () => {
    const change = vi.fn();
    render(<><label htmlFor="map">Email</label><JiraFieldCombobox id="map" value="customfield_10" fields={fields} onChange={change} /><button>Outside</button></>);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'uncommitted search' } });
    fireEvent.blur(input, { relatedTarget: screen.getByRole('button', { name: 'Outside' }) });
    expect(change).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('Global email (customfield_10)');
  });
});

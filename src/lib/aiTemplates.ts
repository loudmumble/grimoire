export interface TemplateContext {
  selection?: string;
  title?: string;
  content?: string;
  filename?: string;
}

export function processTemplate(template: string, context: TemplateContext): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  const values: Record<string, string | undefined> = {
    selection: context.selection,
    title: context.title,
    content: context.content,
    filename: context.filename,
    date,
    time,
    datetime: `${date} ${time}`,
  };

  return template.replace(
    /\{\{(selection|title|content|filename|date|time|datetime)\}\}/g,
    (match, key: string) => (values[key] !== undefined ? values[key]! : match),
  );
}

export const TEMPLATE_VARIABLES = [
  { name: "{{selection}}", description: "Selected text (floating toolbar)" },
  { name: "{{title}}", description: "Current note title" },
  { name: "{{content}}", description: "Current note content" },
  { name: "{{filename}}", description: "Current note filename" },
  { name: "{{date}}", description: "Current date (YYYY-MM-DD)" },
  { name: "{{time}}", description: "Current time (HH:MM)" },
  { name: "{{datetime}}", description: "Current date and time" },
];

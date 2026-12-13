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

  let result = template;

  if (context.selection !== undefined) {
    const sel = context.selection;
    result = result.replace(/\{\{selection\}\}/g, () => sel);
  }
  if (context.title !== undefined) {
    const t = context.title;
    result = result.replace(/\{\{title\}\}/g, () => t);
  }
  if (context.content !== undefined) {
    const c = context.content;
    result = result.replace(/\{\{content\}\}/g, () => c);
  }
  if (context.filename !== undefined) {
    const f = context.filename;
    result = result.replace(/\{\{filename\}\}/g, () => f);
  }

  result = result.replace(/\{\{date\}\}/g, () => date);
  result = result.replace(/\{\{time\}\}/g, () => time);
  result = result.replace(/\{\{datetime\}\}/g, () => `${date} ${time}`);

  return result;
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

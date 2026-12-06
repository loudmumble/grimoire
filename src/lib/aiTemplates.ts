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
    result = result.replace(/\{\{selection\}\}/g, context.selection);
  }
  if (context.title !== undefined) {
    result = result.replace(/\{\{title\}\}/g, context.title);
  }
  if (context.content !== undefined) {
    result = result.replace(/\{\{content\}\}/g, context.content);
  }
  if (context.filename !== undefined) {
    result = result.replace(/\{\{filename\}\}/g, context.filename);
  }

  result = result.replace(/\{\{date\}\}/g, date);
  result = result.replace(/\{\{time\}\}/g, time);
  result = result.replace(/\{\{datetime\}\}/g, `${date} ${time}`);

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

/** F-209: one part of a project, by catalogue type (see catalog.ts). */
export interface ProjectPart {
  type: string;
  name?: string;
  count: number;
}

export interface Project {
  id: string;
  title: string;
  region: string;
  types?: ProjectPart[];
  specId: string | null;
  updatedAt: string;
}

export interface ToolNote {
  name: string;
  ok: boolean;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: { text: string; tools?: ToolNote[]; attachments?: number };
}

export interface Status {
  llmConfigured: boolean;
  regions: { id: string; label: string; currency: string }[];
  /** The build of this page the server holds now. */
  version?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly hint?: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data?.error;
    throw new ApiError(typeof error === 'string' ? error : (error?.message ?? 'Something went wrong.'), response.status, error?.hint);
  }
  return data as T;
}

export type StreamEvent =
  | { event: 'tool_start'; data: { name: string } }
  | { event: 'tool_end'; data: { name: string; ok: boolean; error?: string; show?: string; jobId?: string } }
  | { event: 'reply'; data: Message }
  | { event: 'fail'; data: { message: string; hint?: string } };

/** Send a message and read the agent's progress as it happens. */
export async function sendMessage(projectId: string, text: string, onEvent: (event: StreamEvent) => void, images: string[] = []): Promise<void> {
  const response = await fetch(`/api/projects/${projectId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(images.length > 0 ? { text, images } : { text }),
  });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null);
    throw new ApiError(typeof data?.error === 'string' ? data.error : 'The message could not be sent.', response.status);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event && data) onEvent({ event, data: JSON.parse(data) } as StreamEvent);
    }
  }
}

/** What each tool is doing, in the user's terms. */
export const TOOL_LABELS: Record<string, string> = {
  parse_brief: 'Reading your requirement',
  check_feasibility: 'Checking feasibility and cost',
  compile_plan: 'Drawing the floor plan',
  fix_plan: 'Fixing plan problems',
  build_3d: 'Building the 3D model',
  furnish_room: 'Placing furniture',
  arrange_furniture: 'Arranging the furniture',
  export_pdf: 'Preparing the PDF',
  create_tour: 'Creating the walkthrough',
  walkthrough_view: 'Showing it',
  ai_model: 'Choosing the AI model',
  queue_render: 'Requesting a render',
  get_render: 'Checking on a job',
  compose_video: 'Starting the video',
  create_marketing: 'Making the marketing file',
  create_pictures: 'Making realistic pictures',
  get_spec: 'Reading the current plan',
  update_spec: 'Updating the plan',
  edit_district: 'Drawing the map',
  add_building: 'Adding the building',
  make_object: 'Designing the object',
  write_scene: 'Writing the scene in 3D',
  run_plan: 'Starting the build, part by part',
  redo_part: 'Making that part again',
  plan_options: 'Laying out other options',
  export_ifc: 'Preparing the BIM model',
  export_cad: 'Preparing the CAD drawings',
  design_services: 'Designing the wiring and plumbing',
  edit_services: 'Changing the wiring and plumbing',
  get_services: 'Reading the wiring and plumbing',
  engineering_report: 'Working out the engineering',
  design_utilities: 'Planning the utilities',
  edit_utilities: 'Changing the utilities',
  make_film: 'Starting the walkthrough film',
  selling_details: 'Keeping the selling details',
};

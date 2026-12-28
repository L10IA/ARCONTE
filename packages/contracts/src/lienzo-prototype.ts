/** Datos declarativos del prototipo. El estudio y su historial pertenecen a un proyecto. */
export type BrandKit = {
  name: string;
  primary: string;
  accent: string;
  background: string;
  ink: string;
  font: string;
  headingFont: string;
  radius: number;
  buttonStyle: 'solid' | 'outline';
  logoPath?: string;
  logoSha256?: string;
};

export type ProtoElement = {
  id: string;
  kind: 'heading' | 'text' | 'button' | 'email' | 'password' | 'input' | 'card' | 'image' | 'shape';
  text: string;
  sourceNodeId?: string;
  required?: boolean;
  targetId?: string;
  color?: string;
  fill?: string;
  fontSize?: number;
  imagePath?: string;
  imageSha256?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

export type ProtoScreen = {
  id: string;
  name: string;
  kind: 'login' | 'dashboard' | 'custom';
  sourceDocumentId: string;
  sourceFrameId: string;
  sourceRevision: number;
  elements: ProtoElement[];
};

export type Prototype = {
  id: string;
  name: string;
  startId: string;
  screens: ProtoScreen[];
};

export type PrototypeContent = { brand: BrandKit; prototypes: Prototype[] };
export type PrototypeStudio = PrototypeContent & {
  projectId: string;
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
};

export const defaultBrand: BrandKit = {
  name: 'Estudio Norte',
  primary: '#204B8C',
  accent: '#D96638',
  background: '#F5F6FA',
  ink: '#192332',
  font: 'Segoe UI',
  headingFont: 'Georgia',
  radius: 8,
  buttonStyle: 'solid',
};

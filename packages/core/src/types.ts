export type TargetPlatform =
  | 'web'
  | 'desktop-webview'
  | 'mobile-webview'
  | 'react-native'
  | 'flutter'
  | 'ios-native'
  | 'android-native'
  | 'desktop-native';

export type LogicalUnit = 'px' | 'rem' | 'rpx' | 'pt' | 'dp';

export type ModificationScope =
  | 'single-element'
  | 'call-site'
  | 'instance-condition'
  | 'component-global';

export interface SourceLocation {
  filePath: string;
  line: number;
  column: number;
  tagName: string;
}

export interface ComponentFrame {
  name: string;
  definitionSource?: SourceLocation;
  callSiteSource?: SourceLocation;
  instanceKey?: string;
}

export interface ReuseStats {
  isReusableComponent: boolean;
  sameDefinitionCountOnPage: number;
  sameCallSiteCountOnPage: number;
  instanceIndex: number;
  supportsCallSitePassthrough: boolean;
}

export interface VCTAnchorIdentity {
  anchorId: string;
  platform: TargetPlatform;
  unit: LogicalUnit;
  routeKey: string;
  tagName: string;
  componentChain: ComponentFrame[];
  leafSource?: SourceLocation;
  callSiteSource?: SourceLocation;
  reuseStats: ReuseStats;
  selectedScope: ModificationScope;
}

export type EditableStyleKey =
  | 'marginTop'
  | 'marginRight'
  | 'marginBottom'
  | 'marginLeft'
  | 'paddingTop'
  | 'paddingRight'
  | 'paddingBottom'
  | 'paddingLeft'
  | 'width'
  | 'height'
  | 'fontSize'
  | 'fontWeight'
  | 'color'
  | 'backgroundColor'
  | 'borderRadius'
  | 'opacity'
  | 'zIndex'
  | 'translate';

export const CSS_PROPERTY_MAP: Record<EditableStyleKey, string> = {
  marginTop: 'margin-top',
  marginRight: 'margin-right',
  marginBottom: 'margin-bottom',
  marginLeft: 'margin-left',
  paddingTop: 'padding-top',
  paddingRight: 'padding-right',
  paddingBottom: 'padding-bottom',
  paddingLeft: 'padding-left',
  width: 'width',
  height: 'height',
  fontSize: 'font-size',
  fontWeight: 'font-weight',
  color: 'color',
  backgroundColor: 'background-color',
  borderRadius: 'border-radius',
  opacity: 'opacity',
  zIndex: 'z-index',
  translate: 'translate'
};

export interface SinglePatchPayload {
  patchId: string;
  sessionToken: string;
  platform: TargetPlatform;
  targetLocation: SourceLocation;
  scope: 'single-element' | 'call-site' | 'component-global';
  expectedSha256?: string;
  dryRun?: boolean;
  textEdit?: {
    expectedOldText: string;
    newText: string;
  };
  styleEdit?: Partial<Record<EditableStyleKey, string | null>>;
  classEdit?: {
    replaceMap: Record<string, string>;
  };
}

export interface PatchResponse {
  ok: boolean;
  patchId: string;
  dryRun: boolean;
  targetFile: string;
  message: string;
  currentSha256?: string;
  afterSha256?: string;
  diffSnippet?: string;
  refusalCode?:
    | 'INVALID_TOKEN'
    | 'PATH_OUT_OF_BOUNDS'
    | 'UNSUPPORTED_EXTENSION'
    | 'PAYLOAD_TOO_LARGE'
    | 'HASH_CONFLICT'
    | 'NODE_NOT_FOUND'
    | 'DYNAMIC_BINDING'
    | 'SYNTAX_ERROR';
}

export interface UndoPatchRequest {
  patchId: string;
  sessionToken: string;
}

export interface UndoPatchResponse {
  ok: boolean;
  patchId: string;
  targetFile?: string;
  restoredSha256?: string;
  message: string;
}

export interface VerificationResult {
  status: 'verified' | 'style-overridden' | 'collateral-change' | 'target-missing';
  message: string;
  mismatchedKeys: EditableStyleKey[];
  affectedSiblingCount: number;
}

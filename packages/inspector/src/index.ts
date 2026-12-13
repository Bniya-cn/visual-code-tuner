import {
  type ComponentFrame,
  type EditableStyleKey,
  type ReuseStats,
  type ScopeResolution,
  type SourceLocation,
  type VCTAnchorIdentity,
  CSS_PROPERTY_MAP,
  parseSourceAttr,
  resolveModificationScopes
} from '@vct/core';

export interface DevHandshake {
  endpoint: string;
  agent?: boolean;
  sessionToken: string;
}

declare global {
  interface Window {
    __VCT_DEV_HANDSHAKE__?: DevHandshake;
  }
}

export interface InspectedTarget {
  element: HTMLElement;
  identity: VCTAnchorIdentity;
  scopeResolution: ScopeResolution;
  sameSourceElements: HTMLElement[];
  sameComponentElements: HTMLElement[];
  computedStyles: Record<EditableStyleKey, string>;
  directText: string | null;
  existingClassAttr: string;
}

let anchorSeq = 1;

export function detectDevHandshake(): DevHandshake | null {
  if (typeof window === 'undefined') return null;
  const hs = window.__VCT_DEV_HANDSHAKE__;
  if (hs && typeof hs.endpoint === 'string' && typeof hs.sessionToken === 'string') {
    return hs;
  }
  return null;
}

export function getCurrentRouteKey(): string {
  if (typeof window === 'undefined') return '/';
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

function getReactFiber(el: HTMLElement): any | null {
  const keys = Object.keys(el);
  const fiberKey = keys.find(
    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
  );
  return fiberKey ? (el as any)[fiberKey] : null;
}

function checkReactComponentSupportsPassthrough(compType: any): boolean {
  if (!compType) return false;
  const fn = typeof compType === 'function' ? compType : compType.render;
  if (typeof fn !== 'function') return false;
  const src = Function.prototype.toString.call(fn);
  const head = src.slice(0, 320);
  return (
    head.includes('className') ||
    head.includes('style') ||
    head.includes('...props') ||
    head.includes('...rest') ||
    /function\s*\w*\s*\(\s*props\b/.test(head) ||
    /^\(\s*props\b/.test(head)
  );
}

function extractReactInfo(el: HTMLElement): {
  chain: ComponentFrame[];
  nearestComponentType: any | null;
  isRootOfNearestComponent: boolean;
  supportsPassthrough: boolean;
  callSiteFromFiber: SourceLocation | null;
} {
  const startFiber = getReactFiber(el);
  if (!startFiber) {
    return {
      chain: [],
      nearestComponentType: null,
      isRootOfNearestComponent: false,
      supportsPassthrough: false,
      callSiteFromFiber: null
    };
  }

  const chain: ComponentFrame[] = [];
  let nearestComponentType: any | null = null;
  let isRootOfNearestComponent = false;
  let supportsPassthrough = false;
  let callSiteFromFiber: SourceLocation | null = null;

  let curr = startFiber.return;
  let hostAncestorsCount = 0;
  while (curr) {
    if (typeof curr.type === 'string') {
      hostAncestorsCount++;
    } else if (typeof curr.type === 'function' || (curr.type && typeof curr.type === 'object')) {
      const rawName =
        curr.type.displayName ||
        curr.type.name ||
        curr.type.render?.displayName ||
        curr.type.render?.name ||
        'AnonymousComponent';

      // Skip React Router internal context providers to keep user component chain clean
      const isRouterInternal = /^(Router|Routes|Route|RenderedRoute|Navigation|Location)/.test(rawName);
      if (!isRouterInternal) {
        const callSiteRaw = curr.memoizedProps?.__vctCallsite as string | undefined;
        const parsedCallsite = parseSourceAttr(callSiteRaw);

        if (!nearestComponentType) {
          nearestComponentType = curr.type;
          isRootOfNearestComponent = hostAncestorsCount === 0;
          supportsPassthrough = checkReactComponentSupportsPassthrough(curr.type);
          if (parsedCallsite) {
            callSiteFromFiber = parsedCallsite;
          }
        }

        let defSource: SourceLocation | undefined;
        if (curr._debugSource?.fileName) {
          defSource = {
            filePath: String(curr._debugSource.fileName),
            line: Number(curr._debugSource.lineNumber || 1),
            column: Number(curr._debugSource.columnNumber || 1),
            tagName: rawName
          };
        }

        chain.push({
          name: rawName,
          definitionSource: defSource,
          callSiteSource: parsedCallsite ?? undefined,
          instanceKey: curr.key != null ? String(curr.key) : undefined
        });
      }
    }
    curr = curr.return;
  }

  return {
    chain: chain.reverse(),
    nearestComponentType,
    isRootOfNearestComponent,
    supportsPassthrough,
    callSiteFromFiber
  };
}

function extractVueInfo(el: HTMLElement): {
  chain: ComponentFrame[];
  nearestVueType: any | null;
  isRootOfNearestComponent: boolean;
  supportsPassthrough: boolean;
  callSiteFromVnode: SourceLocation | null;
} {
  const comp = (el as any).__vueParentComponent;
  if (!comp) {
    return {
      chain: [],
      nearestVueType: null,
      isRootOfNearestComponent: false,
      supportsPassthrough: false,
      callSiteFromVnode: null
    };
  }

  const chain: ComponentFrame[] = [];
  let nearestVueType: any | null = null;
  let isRootOfNearestComponent = false;
  let supportsPassthrough = false;
  let callSiteFromVnode: SourceLocation | null = null;

  let curr = comp;
  while (curr) {
    const typeObj = curr.type;
    const rawName = typeObj?.__name || typeObj?.name || 'VueComponent';
    const isInternal = /^(RouterView|RouterLink|BaseTransition|Transition)$/.test(rawName);
    if (!isInternal && typeObj) {
      const vnodeCallsiteRaw =
        curr.vnode?.props?.['data-vct-callsite'] || curr.attrs?.['data-vct-callsite'];
      const parsedCallsite = parseSourceAttr(vnodeCallsiteRaw);

      if (!nearestVueType) {
        nearestVueType = typeObj;
        isRootOfNearestComponent = curr.subTree?.el === el;
        supportsPassthrough = typeObj.inheritAttrs !== false && isRootOfNearestComponent;
        if (parsedCallsite) {
          callSiteFromVnode = parsedCallsite;
        }
      }

      chain.push({
        name: rawName,
        definitionSource: typeObj.__file
          ? { filePath: String(typeObj.__file), line: 1, column: 1, tagName: rawName }
          : undefined,
        callSiteSource: parsedCallsite ?? undefined,
        instanceKey: curr.vnode?.key != null ? String(curr.vnode.key) : undefined
      });
    }
    curr = curr.parent;
  }

  return {
    chain: chain.reverse(),
    nearestVueType,
    isRootOfNearestComponent,
    supportsPassthrough,
    callSiteFromVnode
  };
}

export function readComputedStyles(el: HTMLElement): Record<EditableStyleKey, string> {
  const cs = window.getComputedStyle(el);
  const result = {} as Record<EditableStyleKey, string>;
  for (const [key, cssProp] of Object.entries(CSS_PROPERTY_MAP) as Array<[EditableStyleKey, string]>) {
    if (key === 'translate') {
      const rawT = cs.getPropertyValue('translate') || (el.style as any).translate || 'none';
      result.translate = rawT.trim() || 'none';
    } else {
      result[key] = cs.getPropertyValue(cssProp).trim();
    }
  }
  return result;
}

export function extractDirectStaticText(el: HTMLElement): string | null {
  if (el.children.length > 0) return null;
  return (el.textContent ?? '').trim();
}

export function inspectElement(el: HTMLElement): InspectedTarget {
  const rawLeaf = el.getAttribute('data-vct-source');
  const leafSource = parseSourceAttr(rawLeaf) ?? undefined;

  const domCallSiteAttr = el.getAttribute('data-vct-callsite');
  const domCallSite = parseSourceAttr(domCallSiteAttr);

  const reactInfo = extractReactInfo(el);
  const vueInfo = extractVueInfo(el);

  const componentChain = reactInfo.chain.length > 0 ? reactInfo.chain : vueInfo.chain;
  const callSiteSource =
    domCallSite ?? reactInfo.callSiteFromFiber ?? vueInfo.callSiteFromVnode ?? undefined;

  const isRootOfComponent =
    Boolean(domCallSite) ||
    reactInfo.isRootOfNearestComponent ||
    vueInfo.isRootOfNearestComponent;

  const supportsPassthrough =
    Boolean(domCallSite) ||
    reactInfo.supportsPassthrough ||
    vueInfo.supportsPassthrough;

  // Collect all elements sharing exact leaf data-vct-source OR runtime component type
  let sameSourceElements: HTMLElement[] = [];
  if (rawLeaf) {
    sameSourceElements = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-vct-source="${CSS.escape(rawLeaf)}"]`)
    );
  }

  let sameComponentElements: HTMLElement[] = [];
  if (sameSourceElements.length > 0) {
    sameComponentElements = sameSourceElements;
  } else if (reactInfo.nearestComponentType) {
    const allEls = Array.from(document.querySelectorAll<HTMLElement>(el.tagName.toLowerCase()));
    sameComponentElements = allEls.filter((candidate) => {
      const f = getReactFiber(candidate);
      return f?.return?.type === reactInfo.nearestComponentType;
    });
  } else if (vueInfo.nearestVueType) {
    const allEls = Array.from(document.querySelectorAll<HTMLElement>(el.tagName.toLowerCase()));
    sameComponentElements = allEls.filter(
      (candidate) => (candidate as any).__vueParentComponent?.type === vueInfo.nearestVueType
    );
  } else {
    sameComponentElements = [el];
  }

  let sameCallSiteCountOnPage = 1;
  if (callSiteSource) {
    const encodedCallsite = `${callSiteSource.filePath}:${callSiteSource.line}:${callSiteSource.column}:${callSiteSource.tagName}`;
    const domMatches = document.querySelectorAll(`[data-vct-callsite="${CSS.escape(encodedCallsite)}"]`).length;
    if (domMatches > 0) {
      sameCallSiteCountOnPage = domMatches;
    } else if (reactInfo.nearestComponentType) {
      sameCallSiteCountOnPage = sameComponentElements.filter((candidate) => {
        const f = getReactFiber(candidate);
        return f?.return?.memoizedProps?.__vctCallsite === encodedCallsite;
      }).length || 1;
    }
  } else if (sameComponentElements.length > 1) {
    sameCallSiteCountOnPage = sameComponentElements.length;
  }

  const sameDefinitionCountOnPage = Math.max(1, sameComponentElements.length);
  const instanceIndex = Math.max(0, sameComponentElements.indexOf(el));
  const isReusableComponent =
    sameDefinitionCountOnPage > 1 ||
    Boolean(callSiteSource && leafSource && callSiteSource.filePath !== leafSource.filePath);

  const reuseStats: ReuseStats = {
    isReusableComponent,
    sameDefinitionCountOnPage,
    sameCallSiteCountOnPage,
    instanceIndex,
    supportsCallSitePassthrough: supportsPassthrough
  };

  const scopeResolution = resolveModificationScopes({
    leafSource,
    callSiteSource,
    reuseStats,
    isRootOfComponent
  });

  const identity: VCTAnchorIdentity = {
    anchorId: `vct-${anchorSeq++}`,
    platform: 'web',
    unit: 'px',
    routeKey: getCurrentRouteKey(),
    tagName: el.tagName.toLowerCase(),
    componentChain,
    leafSource,
    callSiteSource,
    reuseStats,
    selectedScope: scopeResolution.defaultScope
  };

  return {
    element: el,
    identity,
    scopeResolution,
    sameSourceElements: sameComponentElements.filter((item) => item !== el),
    sameComponentElements,
    computedStyles: readComputedStyles(el),
    directText: extractDirectStaticText(el),
    existingClassAttr: el.getAttribute('class') ?? ''
  };
}

export function findTargetAfterHmr(params: {
  leafSourceRaw: string | null;
  elementId: string | null;
  instanceIndex: number;
  tagName: string;
}): { target: HTMLElement | null; siblings: HTMLElement[] } {
  if (params.leafSourceRaw) {
    const matches = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-vct-source="${CSS.escape(params.leafSourceRaw)}"]`)
    );
    if (matches.length > 0) {
      const target =
        (params.elementId
          ? matches.find((m) => m.id === params.elementId)
          : undefined) ??
        matches[params.instanceIndex] ??
        matches[0];
      return {
        target,
        siblings: matches.filter((m) => m !== target)
      };
    }
  }

  if (params.elementId) {
    const byId = document.getElementById(params.elementId);
    if (byId) {
      return { target: byId, siblings: [] };
    }
  }

  return { target: null, siblings: [] };
}

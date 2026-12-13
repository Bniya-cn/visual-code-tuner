import type { ModificationScope, SourceLocation, ReuseStats } from './types.js';

export interface ScopeResolution {
  defaultScope: 'single-element' | 'call-site' | 'component-global';
  options: Array<{
    scope: 'single-element' | 'call-site' | 'component-global';
    label: string;
    enabled: boolean;
    disabledReason?: string;
    targetLocation?: SourceLocation;
  }>;
}

/**
 * 复用组件作用域决策纯函数：
 * 严格区分「普通单节点」、「父组件调用处定制 (call-site)」与「公共组件定义全局修改 (component-global)」。
 * 若同一调用点由 v-for / .map 渲染出多个实例，或组件根节点未透传外部属性，则显式禁用 call-site 并说明原因。
 */
export function resolveModificationScopes(params: {
  leafSource?: SourceLocation;
  callSiteSource?: SourceLocation;
  reuseStats: ReuseStats;
  isRootOfComponent?: boolean;
}): ScopeResolution {
  const { leafSource, callSiteSource, reuseStats, isRootOfComponent = true } = params;

  if (!reuseStats.isReusableComponent) {
    return {
      defaultScope: 'single-element',
      options: [
        {
          scope: 'single-element',
          label: '仅当前元素',
          enabled: Boolean(leafSource),
          disabledReason: leafSource ? undefined : '未检测到本地源码坐标（当前为纯预览模式）',
          targetLocation: leafSource
        }
      ]
    };
  }

  let callSiteEnabled = true;
  let callSiteReason: string | undefined;

  if (!callSiteSource) {
    callSiteEnabled = false;
    callSiteReason = '未定位到父组件调用点坐标';
  } else if (!isRootOfComponent) {
    callSiteEnabled = false;
    callSiteReason = '当前选中的是公共组件内部深层子节点，外部调用点透传仅作用于组件根元素';
  } else if (!reuseStats.supportsCallSitePassthrough) {
    callSiteEnabled = false;
    callSiteReason = '该组件根节点未透传外部 class / style 属性（如 inheritAttrs: false 或未接收 className）';
  } else if (reuseStats.sameCallSiteCountOnPage > 1) {
    callSiteEnabled = false;
    callSiteReason = `该调用点处于循环渲染中（同页共 ${reuseStats.sameCallSiteCountOnPage} 项共享同一调用坐标），V0.1 拒绝硬写单实例样式`;
  }

  const globalEnabled = Boolean(leafSource);
  const defaultScope: ModificationScope = callSiteEnabled ? 'call-site' : 'component-global';

  return {
    defaultScope,
    options: [
      {
        scope: 'call-site',
        label: '仅当前调用处 (不影响其他复用处)',
        enabled: callSiteEnabled,
        disabledReason: callSiteReason,
        targetLocation: callSiteSource
      },
      {
        scope: 'component-global',
        label: `全局复用组件 (本页共 ${reuseStats.sameDefinitionCountOnPage} 处同步生效)`,
        enabled: globalEnabled,
        disabledReason: globalEnabled ? undefined : '未检测到组件定义文件坐标',
        targetLocation: leafSource
      }
    ]
  };
}

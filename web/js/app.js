/* 渲染入口注册：actions 只依赖这个中介，避免与视图模块循环引用。 */
let renderImpl = null;

export function setRerender(fn) { renderImpl = fn; }
export function rerender(opts) { if (renderImpl) renderImpl(opts || {}); }

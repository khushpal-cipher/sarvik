export class Bus {
  handlers = {};
  on(name, fn) { (this.handlers[name] ??= []).push(fn); return () => this.off(name, fn); }
  once(name, fn) { this.on(name, (...a) => { this.off(name, fn); fn(...a); }); }
  off(name, fn) { this.handlers[name].splice(this.handlers[name].indexOf(fn), 1); }
  emit(name, ...args) { for (const fn of this.handlers[name]) fn(...args); }
}

declare module 'bootstrap/js/src/modal.js' {
  export default class Modal {
    public static getOrCreateInstance(element: Element): Modal;
    public show(): void;
    public hide(): void;
  }
}

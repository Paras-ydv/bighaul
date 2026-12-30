/** What people filled in last time. Kept in this browser only, and saved as they change it. */
export const prefs = {
  get name() {
    return localStorage.getItem('haul.name') ?? '';
  },
  set name(name: string) {
    localStorage.setItem('haul.name', name.trim());
  },
  get approve() {
    return localStorage.getItem('haul.approve') === 'yes';
  },
  set approve(on: boolean) {
    localStorage.setItem('haul.approve', on ? 'yes' : 'no');
  },
  get once() {
    return localStorage.getItem('haul.once') === 'yes';
  },
  set once(on: boolean) {
    localStorage.setItem('haul.once', on ? 'yes' : 'no');
  },
};

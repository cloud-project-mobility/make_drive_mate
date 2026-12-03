const key = '@drivemate/session:v1';
export const sessionStorage = {
  read: async () => localStorage.getItem(key),
  write: async (value: string) => localStorage.setItem(key, value),
  remove: async () => localStorage.removeItem(key),
};

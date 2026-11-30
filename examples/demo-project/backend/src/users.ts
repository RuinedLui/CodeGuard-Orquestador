export function getUserById(id: string, users: { id: string; name: string }[]) {
  return users.find((user) => user.id === id);
}

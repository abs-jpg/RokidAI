export function withDeadline(operation, delay, message) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), delay)
  })
  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer))
}

/**
 * Runs an action with variables set in the environment of this process,
 * and puts back what was there. For tests that show a variable is **not**
 * read: nothing else may write the environment.
 */
export async function withEnvironment<Result>(
  variables: Readonly<Record<string, string>>,
  action: () => Promise<Result>,
): Promise<Result> {
  const before = new Map(Object.keys(variables).map((name) => [name, process.env[name]]));
  Object.assign(process.env, variables);
  try {
    return await action();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  }
}

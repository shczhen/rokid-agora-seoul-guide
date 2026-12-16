// Tools the cloud AI can call on the glasses. The SDK delivers each call and returns the result.

/** Walking directions. The page finds the route, shows the map and returns a summary to speak. */
export function createRouteTool(findRoute) {
  return {
    name: 'showRoute',
    description:
      'Show walking directions to a named place on the glasses map. The route starts at a fixed demonstration point in central Seoul. Use when the wearer asks how to get to a place or how far it is.',
    parameters: {
      type: 'object',
      properties: {
        destination: {
          type: 'string',
          description: 'Name of the place in English. Add the district or city when you know it.',
          maxLength: 120,
        },
      },
      required: ['destination'],
      additionalProperties: false,
    },
    async execute({ destination }, { signal }) {
      try {
        return await findRoute(destination, signal);
      } catch {
        return { error: 'No walking route was found.' };
      }
    },
  };
}

export function createStopRouteTool(stopRoute) {
  return {
    name: 'stopRoute',
    description:
      'Stop the walking directions and remove the map. Use when the wearer asks to stop or cancel the directions.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    execute() {
      stopRoute();
      return { stopped: true };
    },
  };
}

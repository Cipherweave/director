type Keys = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>

export const onMac = () => navigator.platform.startsWith('Mac')

/** The key of the app's own shortcuts: Command on a Mac, where Ctrl belongs to the terminal. */
export const held = (e: Keys, mac = onMac()) => (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey)

import { Menu } from 'electron'

/**
 * A Mac takes Command+Q, copy, paste and undo from this menu. Closing the window ends Director, so
 * Command+W, a slip away from Command+Q, is not here.
 */
export const macMenu = () =>
  Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'front' }
      ]
    }
  ])

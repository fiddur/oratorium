import createDOMPurify from 'dompurify'
import { JSDOM } from 'jsdom'

export const purifyWindow = new JSDOM('').window

export const newPurifier = () => createDOMPurify(purifyWindow)

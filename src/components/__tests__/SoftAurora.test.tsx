import { render } from '@testing-library/react';
import SoftAurora from '../SoftAurora';

jest.mock('../SoftAurora.css', () => ({}));
// What ogl does in a browser without WebGL.
jest.mock('ogl', () => ({
  Renderer: class { constructor() { throw new TypeError("Cannot set properties of null (setting 'renderer')"); } },
}));

it('leaves the page standing when the browser has no WebGL', () => {
  const { container, unmount } = render(<><SoftAurora /><button>Continue</button></>);
  expect(container.querySelector('button')).not.toBeNull();
  expect(container.querySelector('canvas')).toBeNull();
  unmount();
});
